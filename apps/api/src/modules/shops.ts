import { Router } from "express";
import { z } from "zod";
import { asyncHandler, fail, ok, serviceUnavailable, zodFail } from "../lib/respond.js";
import { hasServiceRole } from "../config/env.js";
import { NearbyShopsSchema, fetchPublicLanding, getNearbyDigitalShops, resolveLandingProject } from "../lib/shops.js";
import { getPool } from "../lib/pg-client.js";
import { ensureVendorSchema } from "../lib/apply-vendor-schema.js";
import { requireAuth } from "../middleware/auth.js";
import { tryServiceRole } from "../lib/supabase.js";
import { recordVendorVisit, vendorIdForCode } from "../lib/vendor-visits.js";

export const shopsRouter = Router();

shopsRouter.post(
  "/",
  requireAuth,
  asyncHandler(async (req, res) => {
    const parsed = z.object({ name: z.string().min(2).max(120), slug: z.string().max(80).optional() }).safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const slug =
      parsed.data.slug?.trim() ||
      parsed.data.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") ||
      "shop";
    const sb = tryServiceRole();
    if (sb) {
      const { data, error } = await sb
        .from("digital_shops")
        .upsert({ user_id: req.userId, name: parsed.data.name, slug }, { onConflict: "user_id" })
        .select("*")
        .maybeSingle();
      if (!error) return ok(res, { shop: data }, 201);
    }
    const { createMemShop } = await import("../lib/memory.js");
    const shop = createMemShop(req.userId!, parsed.data.name, slug);
    return ok(res, { shop, seeded: true }, 201);
  }),
);

shopsRouter.get(
  "/mine",
  requireAuth,
  asyncHandler(async (req, res) => {
    const sb = tryServiceRole();
    if (sb) {
      const { data, error } = await sb.from("digital_shops").select("*").eq("user_id", req.userId!).maybeSingle();
      if (!error) return ok(res, { shop: data });
    }
    const { getMemShopByUser } = await import("../lib/memory.js");
    return ok(res, { shop: getMemShopByUser(req.userId!), seeded: true });
  }),
);

shopsRouter.get(
  "/nearby",
  asyncHandler(async (req, res) => {
    if (!hasServiceRole()) return serviceUnavailable(res);
    const parsed = NearbyShopsSchema.safeParse({
      origin:
        req.query.lat != null && req.query.lng != null
          ? { lat: Number(req.query.lat), lng: Number(req.query.lng) }
          : (req.body as { origin?: unknown })?.origin ?? null,
      radiusKm: req.query.radiusKm != null ? Number(req.query.radiusKm) : (req.body as { radiusKm?: number })?.radiusKm,
    });
    if (!parsed.success) return zodFail(res, parsed.error);
    const result = await getNearbyDigitalShops(parsed.data);
    if (!result.ok) return fail(res, 400, result.error, result);
    const ids = [...new Set(result.shops.map((s) => s.user_id).filter((id): id is string => !!id && /^[0-9a-f-]{36}$/i.test(id)))];
    if (!ids.length) return ok(res, result);
    try {
      const { rows } = await getPool().query(
        `select user_id::text as user_id, min(price)::float as price_min
           from public.shop_products
          where user_id = any($1::uuid[]) and coalesce(is_active, true) and price is not null
          group by user_id`,
        [ids],
      );
      const by = new Map(rows.map((r) => [String(r.user_id), Number(r.price_min)]));
      return ok(res, {
        ...result,
        shops: result.shops.map((s) => ({ ...s, price_min: s.user_id ? (by.get(String(s.user_id)) ?? null) : null })),
      });
    } catch {
      return ok(res, result);
    }
  }),
);

shopsRouter.get(
  "/:code/landing",
  asyncHandler(async (req, res) => {
    const code = String(req.params.code ?? "").slice(0, 64);
    if (!code) return fail(res, 400, "code required");
    const project = typeof req.query.p === "string" ? req.query.p : typeof req.query.project === "string" ? req.query.project : null;
    const kind = typeof req.query.kind === "string" ? req.query.kind : "q";
    return ok(res, await fetchPublicLanding(code, project, kind));
  }),
);

const cleanPhone = (p?: string | null) => {
  const d = p?.replace(/\D/g, "").slice(-10) ?? "";
  return d.length === 10 ? d : null;
};
const VisitorPhone = z
  .string()
  .max(15)
  .optional()
  .refine((p) => !p || /^\d{10}$/.test(p.replace(/\D/g, "").slice(-10)), "Enter a 10-digit mobile number");

shopsRouter.post(
  "/:code/visit",
  asyncHandler(async (req, res) => {
    const code = String(req.params.code ?? "").slice(0, 64);
    if (!code) return fail(res, 400, "code required");
    const parsed = z
      .object({
        kind: z.string().max(8).optional(),
        source: z.string().max(40).optional(),
        project: z.string().max(80).optional(),
        visit_id: z.string().uuid().optional(),
        visitor_name: z.string().trim().max(80).optional(),
        visitor_phone: z.string().max(20).optional(),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) return zodFail(res, parsed.error);
    const d = parsed.data;
    const pool = getPool();
    const projectParam = typeof req.query.p === "string" ? req.query.p : d.project ?? null;
    const proj = await resolveLandingProject(code, projectParam);
    const name = d.visitor_name || null;
    const phone = cleanPhone(d.visitor_phone);

    let visit: Record<string, unknown> | undefined;
    if (d.visit_id && (name || phone)) {
      // The name/mobile gate completes the anonymous scan logged a moment earlier instead of counting a second visit.
      const { rows } = await pool.query(
        `update public.shop_visits set visitor_name = coalesce($2, visitor_name), visitor_phone = coalesce($3, visitor_phone)
          where id = $1 and code = $4 and visitor_phone is null and created_at > now() - interval '1 day' returning *`,
        [d.visit_id, name, phone, code],
      );
      visit = rows[0];
    }
    if (!visit) {
      const { rows } = await pool.query(
        `insert into public.shop_visits (code, kind, source, visitor_name, visitor_phone, project_id, project_slug, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, now()) returning *`,
        [code, d.kind ?? null, d.source ?? null, name, phone, proj?.id ?? null, proj?.slug ?? null],
      );
      visit = rows[0];
    }
    if (name || phone || !d.visit_id) {
      const vendorId = proj?.user_id ?? (await vendorIdForCode(code).catch(() => null));
      if (vendorId) {
        await recordVendorVisit({ vendorId, name, phone, source: d.kind === "s" ? "shop" : d.kind === "q" ? "stand" : "qr", code }).catch((err) =>
          console.warn("[visit]", err instanceof Error ? err.message : err),
        );
      }
    }
    const count = phone
      ? await pool.query(
          `select count(*)::int n from public.shop_visits where right(regexp_replace(coalesce(visitor_phone, ''), '\\D', '', 'g'), 10) = $1
             and (project_id is not distinct from $2::uuid) and code = $3`,
          [phone, proj?.id ?? null, code],
        )
      : null;
    return ok(res, { visit, visit_count: Number(count?.rows[0]?.n ?? 1) });
  }),
);

shopsRouter.post(
  "/:code/orders",
  asyncHandler(async (req, res) => {
    const code = String(req.params.code ?? "").slice(0, 64);
    if (!code) return fail(res, 400, "code required");
    const parsed = z
      .object({
        project: z.string().max(80).optional(),
        visitor_name: z.string().trim().min(1, "Enter your name").max(80),
        visitor_phone: VisitorPhone.refine((p) => !!p, "Enter a 10-digit mobile number"),
        note: z.string().trim().max(500).optional(),
        items: z.array(z.object({ id: z.string().uuid(), qty: z.number().int().min(1).max(99).optional() })).min(1).max(30),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) return zodFail(res, parsed.error);
    const d = parsed.data;
    const proj = await resolveLandingProject(code, d.project);
    if (!proj) return fail(res, 404, "This shop is not taking orders yet");
    const pool = getPool();
    const { rows: products } = await pool.query(
      `select id, name, price, stock from public.shop_products where project_id = $1 and id = any($2::uuid[]) and coalesce(is_active, true)`,
      [proj.id, d.items.map((i) => i.id)],
    );
    const byId = new Map(products.map((p) => [String(p.id), p]));
    const items = d.items.flatMap((i) => {
      const p = byId.get(i.id);
      return p ? [{ id: p.id, name: p.name, price: Number(p.price ?? 0), qty: i.qty ?? 1 }] : [];
    });
    if (!items.length) return fail(res, 400, "These products are no longer available");
    const total = items.reduce((s, i) => s + i.price * i.qty, 0);
    const { rows } = await pool.query(
      `insert into public.shop_orders (code, project_id, user_id, visitor_name, visitor_phone, items, total_inr, note, status, created_at)
       values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, 'new', now()) returning *`,
      [code, proj.id, proj.user_id, d.visitor_name, cleanPhone(d.visitor_phone), JSON.stringify(items), total, d.note || null],
    );
    return ok(res, { order: rows[0] }, 201);
  }),
);

shopsRouter.post(
  "/:code/inquiry",
  asyncHandler(async (req, res) => {
    const code = String(req.params.code ?? "").slice(0, 64);
    const parsed = z
      .object({
        project: z.string().max(80).optional(),
        visitor_name: z.string().trim().min(1, "Enter your name").max(80),
        visitor_phone: VisitorPhone.refine((p) => !!p, "Enter a 10-digit mobile number"),
        message: z.string().trim().min(2, "Write your question").max(1000),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) return zodFail(res, parsed.error);
    const d = parsed.data;
    const proj = await resolveLandingProject(code, d.project);
    if (!proj) return fail(res, 404, "Shop not found");
    const { rows } = await getPool().query(
      `insert into public.shop_orders (code, project_id, user_id, visitor_name, visitor_phone, items, total_inr, note, status, created_at)
       values ($1, $2, $3, $4, $5, '[]'::jsonb, 0, $6, 'inquiry', now()) returning id, status, created_at`,
      [code, proj.id, proj.user_id, d.visitor_name, cleanPhone(d.visitor_phone), d.message],
    );
    return ok(res, { inquiry: rows[0] }, 201);
  }),
);

const q = (sql: string, params: unknown[] = []) => getPool().query(sql, params);
const uuidId = z.string().uuid();
const dayKey = () => new Date().toISOString().slice(0, 10);
const firstName = (name: unknown) => {
  const n = String(name ?? "").trim().split(/\s+/)[0] ?? "";
  return n.slice(0, 40) || "Customer";
};

async function shopVendor(code: string) {
  const id = await vendorIdForCode(code.slice(0, 80));
  return id && /^[0-9a-f-]{36}$/i.test(id) ? id : null;
}

/** Public extras the store payload does not carry: visit count, upload dates, today's menu flag, OPD token. */
shopsRouter.get(
  "/:code/shelf",
  asyncHandler(async (req, res) => {
    await ensureVendorSchema();
    const code = String(req.params.code ?? "").slice(0, 80);
    const vendorId = await shopVendor(code);
    if (!vendorId) return fail(res, 404, "Shop not found");
    const day = dayKey();
    const [items, visits, opd, cooking] = await Promise.all([
      q(
        `select id, created_at,
                (coalesce(cta->>'today_off','') = 'true' and coalesce(cta->>'off_on','') = $2) as today_off
           from public.shop_products
          where user_id = $1 and coalesce(is_active, true)
          order by sort_order nulls last, created_at desc`,
        [vendorId, day],
      ),
      q(`select count(*)::int n from public.shop_visits where code = $1`, [code]),
      q(
        `select count(*)::int n from public.shop_orders
          where vendor_id = $1 and created_at >= date_trunc('day', now()) and coalesce(note, '') like 'appointment%'`,
        [vendorId],
      ),
      q(
        `select items from public.shop_orders
          where vendor_id = $1 and created_at >= date_trunc('day', now())
            and coalesce(status, '') in ('new', 'cook')`,
        [vendorId],
      ),
    ]);
    const tally = new Map<string, number>();
    for (const row of cooking.rows) {
      const list = Array.isArray(row.items) ? row.items : [];
      for (const raw of list) {
        if (!raw || typeof raw !== "object") continue;
        const name = String((raw as { name?: unknown }).name ?? "").trim().slice(0, 80);
        const qty = Math.max(1, Math.min(99, Number((raw as { qty?: unknown }).qty ?? 1) || 1));
        if (name) tally.set(name, (tally.get(name) ?? 0) + qty);
      }
    }
    const today = Number(opd.rows[0]?.n ?? 0);
    return ok(res, {
      visits: Number(visits.rows[0]?.n ?? 0),
      opd: { today, next: today + 1 },
      slip: [...tally.entries()].map(([name, qty]) => ({ name, qty })),
      items: items.rows.map((r) => ({
        id: r.id,
        created_at: r.created_at,
        today_off: r.today_off === true,
      })),
    });
  }),
);

/** Owner kitchen slip and delivery route for today. Names are shortened; phones are not returned. */
shopsRouter.get(
  "/:code/desk",
  requireAuth,
  asyncHandler(async (req, res) => {
    await ensureVendorSchema();
    const code = String(req.params.code ?? "").slice(0, 80);
    const vendorId = await shopVendor(code);
    if (!vendorId || vendorId !== req.userId) return fail(res, 403, "Only this shop can open the kitchen");
    const { rows } = await q(
      `select id, status, items, total_inr, visitor_name, address, note, created_at
         from public.shop_orders
        where vendor_id = $1 and created_at >= date_trunc('day', now())
          and coalesce(status, '') not in ('cancelled', 'inquiry')
        order by created_at asc
        limit 40`,
      [vendorId],
    );
    return ok(res, {
      orders: rows.map((r) => ({
        id: r.id,
        status: r.status,
        items: Array.isArray(r.items) ? r.items : [],
        total_inr: Number(r.total_inr ?? 0),
        name: firstName(r.visitor_name),
        address: r.address ? String(r.address).slice(0, 180) : "",
        note: r.note ? String(r.note).slice(0, 180) : "",
        created_at: r.created_at,
      })),
    });
  }),
);

shopsRouter.patch(
  "/:code/menu",
  requireAuth,
  asyncHandler(async (req, res) => {
    await ensureVendorSchema();
    const code = String(req.params.code ?? "").slice(0, 80);
    const parsed = z.object({ product_id: uuidId, today_off: z.boolean() }).safeParse(req.body ?? {});
    if (!parsed.success) return zodFail(res, parsed.error);
    const vendorId = await shopVendor(code);
    if (!vendorId || vendorId !== req.userId) return fail(res, 403, "Only this shop can change today's menu");
    const { rows } = await q(
      `update public.shop_products
          set cta = coalesce(cta, '{}'::jsonb) || jsonb_build_object('today_off', $3::boolean, 'off_on', $4::text),
              updated_at = now()
        where id = $1 and user_id = $2
        returning id`,
      [parsed.data.product_id, vendorId, parsed.data.today_off, dayKey()],
    );
    if (!rows[0]) return fail(res, 404, "Item not found");
    return ok(res, { id: rows[0].id, today_off: parsed.data.today_off });
  }),
);

const step: Record<string, string> = { new: "cook", cook: "out", out: "done" };

shopsRouter.patch(
  "/:code/orders/:orderId",
  requireAuth,
  asyncHandler(async (req, res) => {
    await ensureVendorSchema();
    const code = String(req.params.code ?? "").slice(0, 80);
    const orderId = uuidId.safeParse(req.params.orderId);
    if (!orderId.success) return fail(res, 400, "Invalid order");
    const parsed = z.object({ status: z.enum(["cook", "out", "done"]) }).safeParse(req.body ?? {});
    if (!parsed.success) return zodFail(res, parsed.error);
    const vendorId = await shopVendor(code);
    if (!vendorId || vendorId !== req.userId) return fail(res, 403, "Only this shop can update the order");
    const cur = await q(`select status from public.shop_orders where id = $1 and vendor_id = $2`, [orderId.data, vendorId]);
    const now = String(cur.rows[0]?.status ?? "");
    if (!cur.rows[0]) return fail(res, 404, "Order not found");
    if (step[now] !== parsed.data.status) return fail(res, 409, "This order has already moved on");
    const { rows } = await q(
      `update public.shop_orders set status = $3, updated_at = now() where id = $1 and vendor_id = $2 returning id, status`,
      [orderId.data, vendorId, parsed.data.status],
    );
    return ok(res, { order: rows[0] });
  }),
);

shopsRouter.post(
  "/:code/bookings",
  requireAuth,
  asyncHandler(async (req, res) => {
    await ensureVendorSchema();
    const code = String(req.params.code ?? "").slice(0, 80);
    const parsed = z
      .object({
        kind: z.enum(["appointment", "trial", "join", "service"]),
        slot: z.string().trim().min(2).max(80),
        mode: z.string().trim().max(40).optional(),
        note: z.string().trim().max(400).optional(),
        address: z.string().trim().max(200).optional(),
        visitor_name: z.string().trim().min(2).max(80),
        visitor_phone: VisitorPhone,
        product_id: uuidId.optional(),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) return zodFail(res, parsed.error);
    const vendorId = await shopVendor(code);
    if (!vendorId) return fail(res, 404, "Shop not found");
    if (vendorId === req.userId) return fail(res, 400, "You cannot book your own shop");
    const d = parsed.data;
    let item: Record<string, unknown> | null = null;
    if (d.product_id) {
      const { rows } = await q(
        `select id, name, price from public.shop_products where id = $1 and user_id = $2 and coalesce(is_active, true)`,
        [d.product_id, vendorId],
      );
      if (!rows[0]) return fail(res, 404, "This item is no longer available");
      item = { id: rows[0].id, name: rows[0].name, price: Number(rows[0].price ?? 0), qty: 1 };
    }
    const note = [d.kind, d.mode, d.slot, d.note].filter(Boolean).join(" · ").slice(0, 500);
    const total = item ? Number(item.price ?? 0) : 0;
    const { rows } = await q(
      `insert into public.shop_orders
         (code, vendor_id, customer_id, visitor_name, visitor_phone, address, note, items, total_inr, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, 'new')
       returning id, status, created_at`,
      [
        code,
        vendorId,
        req.userId,
        d.visitor_name,
        cleanPhone(d.visitor_phone),
        d.address ?? null,
        note,
        JSON.stringify(item ? [item] : []),
        total,
      ],
    );
    const id = String(rows[0].id);
    return ok(res, { id, token: id.replace(/-/g, "").slice(-4).toUpperCase(), status: rows[0].status }, 201);
  }),
);
