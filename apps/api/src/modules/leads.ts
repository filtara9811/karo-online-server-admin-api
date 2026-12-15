import { Router } from "express";
import { z } from "zod";
import { asyncHandler, fail, ok, serviceUnavailable, zodFail } from "../lib/respond.js";
import { hasServiceRole } from "../config/env.js";
import { getServiceRoleClient } from "../lib/supabase.js";
import { requireAuth } from "../middleware/auth.js";
import { logLeadActivity } from "../lib/lead-activity.js";
import { acceptLeadForVendor, distanceSql, matchLeadToVendors, rejectLeadForVendor } from "../lib/vendor-leads.js";
import { getPool } from "../lib/pg-client.js";
import { ensureVendorSchema } from "../lib/apply-vendor-schema.js";
import { ChatError, approveVendor, chatContext, insertMessage } from "../lib/chat.js";

const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

export const leadsRouter = Router();
leadsRouter.use(requireAuth);

const CreateLeadSchema = z.object({
  sub_category_id: z.string().optional(),
  sub_category_name: z.string().min(1).max(160),
  item_ids: z.array(z.string()).optional(),
  item_names: z.array(z.string()).optional(),
  note: z.string().max(1000).optional(),
  address: z.string().max(500).optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
  vendor_types: z.array(z.enum(["wholesaler", "retailer", "manufacturer", "service"])).max(4).optional(),
  search_radius_km: z.number().min(1).max(50).optional(),
  verified_only: z.boolean().optional(),
  online_only: z.boolean().optional(),
});

leadsRouter.post(
  "/",
  asyncHandler(async (req, res) => {
    const parsed = CreateLeadSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const body = parsed.data;
    const sb = hasServiceRole() ? getServiceRoleClient() : req.userClient!;
    const meta = (req.authUser?.user_metadata ?? {}) as { name?: string; phone?: string };
    const who = (
      await getPool().query(
        `select coalesce(nullif(trim(coalesce(c.first_name,'') || ' ' || coalesce(c.last_name,'')), ''), c.name) as name,
                coalesce(c.phone, u.phone) as phone
           from (select $1::uuid as id) x
           left join public.customers c on c.user_id = x.id
           left join public.local_users u on u.id = x.id`,
        [req.userId],
      )
    ).rows[0] as { name?: string | null; phone?: string | null } | undefined;
    const row = {
      customer_id: req.userId,
      customer_name: meta.name || who?.name || null,
      customer_phone: meta.phone || who?.phone || null,
      sub_category_id: body.sub_category_id && isUuid(body.sub_category_id) ? body.sub_category_id : null,
      sub_category_name: body.sub_category_name,
      item_ids: (body.item_ids ?? []).filter(isUuid),
      item_names: body.item_names ?? [],
      note: body.note ?? null,
      address: body.address ?? null,
      lat: body.lat ?? null,
      lng: body.lng ?? null,
      status: "placed",
      source: "quick",
      vendor_types: body.vendor_types ?? null,
      search_radius_km: body.search_radius_km ?? null,
      verified_only: body.verified_only ?? false,
      online_only: body.online_only ?? false,
    };
    await ensureVendorSchema();
    const { data, error } = await sb.from("leads").insert(row).select("*").single();
    if (!error && data) {
      await logLeadActivity(data.id, "created", `Customer sent a ${row.sub_category_name} request`, {
        source: row.source,
        items: row.item_names,
      }, { id: req.userId, role: "customer" });
      const match = await matchLeadToVendors(data.id).catch((err) => {
        console.warn("[leads] match", err instanceof Error ? err.message : err);
        return { notified: 0, auto_accepted: 0 };
      });
      return ok(res, { lead: data, match }, 201);
    }
    const { tableMissing, createMemLead } = await import("../lib/memory.js");
    if (error && tableMissing(error)) {
      const lead = createMemLead({
        customer_id: req.userId!,
        customer_name: row.customer_name,
        customer_phone: row.customer_phone,
        sub_category_id: row.sub_category_id,
        sub_category_name: row.sub_category_name,
        item_ids: row.item_ids,
        item_names: row.item_names,
        note: row.note,
        address: row.address,
        lat: row.lat,
        lng: row.lng,
      });
      return ok(res, { lead, seeded: true }, 201);
    }
    return fail(res, 400, error?.message ?? "Could not create lead");
  }),
);

const AcceptSchema = z.object({}).passthrough();
const RejectSchema = z.object({ reason: z.string().min(1).max(120) });
const MessageSchema = z.object({
  body: z.string().max(4000).optional(),
  image_url: z.string().max(4000).optional(),
  recipient_id: z.string().uuid().nullable().optional(),
  sender_role: z.enum(["customer", "vendor", "staff", "admin"]).optional(),
});

leadsRouter.post(
  "/:id/accept",
  asyncHandler(async (req, res) => {
    const parsed = z.string().uuid().safeParse(req.params.id);
    if (!parsed.success) return fail(res, 400, "Invalid lead id");
    AcceptSchema.parse(req.body ?? {});
    const result = await acceptLeadForVendor(parsed.data, req.userId!);
    if (!result.ok) {
      await logLeadActivity(parsed.data, "accept_failed", `Vendor could not accept: ${result.reason}`, result, { id: req.userId, role: "vendor" });
      return fail(res, result.reason === "not_a_vendor" ? 403 : 409, result.reason, result);
    }
    return ok(res, { result });
  }),
);

leadsRouter.post(
  "/:id/reject",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid lead id");
    const parsed = RejectSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const result = await rejectLeadForVendor(id.data, req.userId!, parsed.data.reason);
    return ok(res, { result });
  }),
);

leadsRouter.get(
  "/shop-orders",
  asyncHandler(async (req, res) => {
    await ensureOrderTrackingSchema();
    const uid = req.userId!;
    try {
      const { rows } = await getPool().query(
        `select o.id, o.vendor_id, o.status, o.items, o.total_inr, o.note, o.created_at, o.updated_at,
                o.cancel_reason, o.cancelled_at, o.carrier, o.tracking_number, o.shipment_status,
                o.eta_text, o.shipment_provider, o.delivered_at, o.address as delivery_address,
                coalesce(v.business_name, v.owner_name, 'Shop') as shop_name,
                v.avatar_url as shop_avatar,
                v.whatsapp as shop_phone,
                v.rating_avg::float as shop_rating,
                coalesce(v.rating_count, 0)::int as shop_rating_count,
                coalesce(v.verified, false) as shop_verified,
                nullif(trim(concat_ws(', ', nullif(v.address, ''), nullif(v.city, ''))), '') as shop_address,
                v.city as city,
                coalesce(v.live_lat, v.lat) as vendor_lat,
                coalesce(v.live_lng, v.lng) as vendor_lng,
                d.slug as shop_code,
                (o.status = 'new') as cancellable,
                (
                  o.status in ('delivered', 'completed', 'done')
                  and coalesce(o.delivered_at, o.updated_at) is not null
                  and coalesce(o.delivered_at, o.updated_at) > now() - interval '7 days'
                  and not exists (
                    select 1 from public.order_return_requests r
                     where r.order_id = o.id and r.customer_id = $1
                  )
                ) as returnable,
                (
                  o.status in ('delivered', 'completed', 'done')
                ) as reviewable,
                (
                  select jsonb_build_object(
                    'id', r.id, 'kind', r.kind, 'reason', r.reason, 'status', r.status, 'created_at', r.created_at
                  )
                    from public.order_return_requests r
                   where r.order_id = o.id and r.customer_id = $1
                   order by r.created_at desc
                   limit 1
                ) as return_request,
                (
                  select jsonb_build_object('stars', rv.stars, 'comment', rv.comment, 'created_at', rv.created_at)
                    from public.vendor_reviews rv
                   where rv.lead_id = o.id and rv.customer_id = $1
                   order by rv.created_at desc
                   limit 1
                ) as review
           from public.shop_orders o
           left join public.vendors v on v.user_id = o.vendor_id
           left join lateral (
             select slug from public.digital_shops where user_id = o.vendor_id and slug is not null limit 1
           ) d on true
          where o.customer_id = $1
          order by o.created_at desc
          limit 200`,
        [uid],
      );
      return ok(res, { orders: rows });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "query failed";
      console.warn("[leads] shop-orders", msg);
      if (/does not exist/i.test(msg)) return ok(res, { orders: [] });
      throw err;
    }
  }),
);

leadsRouter.get(
  "/mine",
  asyncHandler(async (req, res) => {
    await ensureOrderTrackingSchema();
    const uid = req.userId!;
    const pool = getPool();
    const [asCustomer, notifs] = await Promise.all([
      pool.query(
        `select l.*,
                (select count(*)::int from public.lead_messages m
                  where m.lead_id = l.id and m.recipient_id = $1 and m.read_at is null and not m.is_deleted) as unread,
                coalesce(array_length(l.accepted_vendor_ids, 1), 0) as accepted_count,
                v.user_id as vendor_id,
                coalesce(v.business_name, v.owner_name) as vendor_name,
                v.avatar_url as vendor_avatar,
                n.quoted_price::float as amount,
                cat.image_url as service_image,
                cat.icon as service_icon,
                l.cancel_reason,
                l.cancelled_at,
                l.carrier,
                l.tracking_number,
                l.shipment_status,
                l.eta_text,
                l.shipment_provider,
                l.delivered_at,
                v.address as vendor_address,
                v.city as vendor_city,
                v.rating_avg::float as vendor_rating,
                coalesce(v.rating_count, 0)::int as vendor_rating_count,
                coalesce(v.verified, false) as vendor_verified,
                coalesce(v.live_lat, v.lat) as vendor_lat,
                coalesce(v.live_lng, v.lng) as vendor_lng,
                (
                  l.status in ('placed', 'new', 'pending', 'accepted')
                  and not exists (
                    select 1 from public.vendor_status_updates su
                     where su.lead_id = l.id
                       and su.status_key in ('on_the_way', 'arrived', 'working', 'completed')
                  )
                ) as cancellable,
                (
                  l.status in ('completed', 'delivered', 'done')
                  and coalesce(l.delivered_at, l.updated_at) is not null
                  and coalesce(l.delivered_at, l.updated_at) > now() - interval '7 days'
                  and not exists (
                    select 1 from public.order_return_requests r
                     where r.order_id = l.id and r.customer_id = $1
                  )
                ) as returnable,
                (l.status in ('completed', 'delivered', 'done')) as reviewable,
                coalesce((
                  select jsonb_agg(jsonb_build_object('key', su.status_key, 'at', su.created_at) order by su.created_at)
                    from public.vendor_status_updates su
                   where su.lead_id = l.id and su.status_key is not null
                ), '[]'::jsonb) as progress_steps,
                (
                  select jsonb_build_object(
                    'id', r.id, 'kind', r.kind, 'reason', r.reason, 'status', r.status, 'created_at', r.created_at
                  )
                    from public.order_return_requests r
                   where r.order_id = l.id and r.customer_id = $1
                   order by r.created_at desc
                   limit 1
                ) as return_request,
                (
                  select jsonb_build_object('stars', rv.stars, 'comment', rv.comment, 'created_at', rv.created_at)
                    from public.vendor_reviews rv
                   where rv.lead_id = l.id and rv.customer_id = $1
                   order by rv.created_at desc
                   limit 1
                ) as review,
                coalesce((
                  select jsonb_agg(jsonb_build_object(
                    'id', q.user_id,
                    'name', q.name,
                    'avatar', q.avatar,
                    'rating', q.rating,
                    'online', q.online,
                    'status', q.status,
                    'responded_at', q.responded_at,
                    'offered_at', q.offered_at,
                    'unread', q.unread
                  ) order by q.pick desc, q.accepted desc, q.responded_at desc nulls last)
                  from (
                    select v2.user_id,
                           coalesce(v2.business_name, v2.owner_name, 'Vendor') as name,
                           v2.avatar_url as avatar,
                           v2.rating_avg as rating,
                           coalesce(v2.is_online, false) as online,
                           case
                             when n.status in ('accepted', 'placed')
                               or v2.user_id = any(coalesce(l.accepted_vendor_ids, '{}'::uuid[]))
                             then 'accepted' else 'pending'
                           end as status,
                           n.responded_at,
                           coalesce(n.created_at, l.created_at) as offered_at,
                           (select count(*)::int from public.lead_messages m
                             where m.lead_id = l.id and m.sender_id = v2.user_id
                               and m.recipient_id = $1 and m.read_at is null
                               and not coalesce(m.is_deleted, false)) as unread,
                           (v2.user_id = l.customer_approved_vendor_id) as pick,
                           (n.status in ('accepted', 'placed')
                             or v2.user_id = any(coalesce(l.accepted_vendor_ids, '{}'::uuid[]))) as accepted
                      from public.vendors v2
                      left join public.lead_notifications n
                        on n.lead_id = l.id and n.vendor_id = v2.user_id
                     where (
                            v2.user_id = any(coalesce(l.accepted_vendor_ids, '{}'::uuid[]))
                         or (n.lead_id = l.id and coalesce(n.status, 'pending') in ('pending', 'accepted', 'placed'))
                           )
                       and coalesce(n.status, 'accepted') <> 'rejected'
                     order by (v2.user_id = l.customer_approved_vendor_id) desc nulls last,
                              (n.status in ('accepted', 'placed')) desc,
                              n.responded_at desc nulls last
                     limit 6
                  ) q
                ), '[]'::jsonb) as offer_vendors
           from public.leads l
           left join public.vendors v
             on v.user_id = coalesce(l.customer_approved_vendor_id, case when array_length(l.accepted_vendor_ids, 1) = 1 then l.accepted_vendor_ids[1] end)
           left join public.lead_notifications n on n.lead_id = l.id and n.vendor_id = v.user_id
           left join public.categories cat on cat.id = l.sub_category_id
          where l.customer_id = $1
          order by coalesce(l.updated_at, l.created_at) desc
          limit 200`,
        [uid],
      ),
      pool.query(
        `select n.*, to_jsonb(l) as leads
           from public.lead_notifications n
           join public.leads l on l.id = n.lead_id
          where n.vendor_id = $1
          order by n.created_at desc
          limit 200`,
        [uid],
      ),
    ]);
    return ok(res, { as_customer: asCustomer.rows, as_vendor: notifs.rows, leads: asCustomer.rows });
  }),
);

/** Prototype Badlein picker — products for the lead's chosen vendor. */
leadsRouter.get(
  "/:id/products",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid lead id");
    await ensureVendorSchema();
    const pool = getPool();
    const lead = (
      await pool.query(
        `select id, customer_id, sub_category_name, customer_approved_vendor_id, accepted_vendor_ids
           from public.leads where id = $1`,
        [id.data],
      )
    ).rows[0] as
      | {
          customer_id: string;
          sub_category_name: string | null;
          customer_approved_vendor_id: string | null;
          accepted_vendor_ids: string[] | null;
        }
      | undefined;
    if (!lead) return fail(res, 404, "Lead not found");
    if (lead.customer_id !== req.userId) return fail(res, 403, "Not your order");
    const vendorId =
      lead.customer_approved_vendor_id ??
      (Array.isArray(lead.accepted_vendor_ids) && lead.accepted_vendor_ids.length === 1
        ? lead.accepted_vendor_ids[0]
        : null);
    if (!vendorId) return ok(res, { products: [], vendor_name: null, current: lead.sub_category_name });
    const vendor = (
      await pool.query(
        `select coalesce(business_name, owner_name) as name from public.vendors where user_id = $1`,
        [vendorId],
      )
    ).rows[0] as { name?: string } | undefined;
    const { rows } = await pool.query(
      `select id, name, price, mrp, image_url, description, unit, sort_order
         from public.shop_products
        where user_id = $1 and coalesce(is_active, true)
        order by sort_order nulls last, name
        limit 40`,
      [vendorId],
    );
    return ok(res, {
      products: rows,
      vendor_id: vendorId,
      vendor_name: vendor?.name ?? null,
      current: lead.sub_category_name,
    });
  }),
);

/** Switch the tracked product (prototype pkPick on track sheet). */
leadsRouter.post(
  "/:id/switch-product",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid lead id");
    const body = z
      .object({
        product_id: z.string().uuid().optional(),
        name: z.string().min(1).max(160),
        price: z.number().nonnegative().optional(),
        icon: z.string().max(16).optional(),
      })
      .safeParse(req.body);
    if (!body.success) return zodFail(res, body.error);
    await ensureVendorSchema();
    const pool = getPool();
    const lead = (
      await pool.query(`select id, customer_id, customer_approved_vendor_id from public.leads where id = $1`, [id.data])
    ).rows[0] as { customer_id: string; customer_approved_vendor_id: string | null } | undefined;
    if (!lead) return fail(res, 404, "Lead not found");
    if (lead.customer_id !== req.userId) return fail(res, 403, "Not your order");
    const note = body.data.icon ? `demo-my-orders-v1 · ${body.data.icon}` : undefined;
    await pool.query(
      `update public.leads
          set sub_category_name = $2,
              note = coalesce($3, note),
              updated_at = now()
        where id = $1`,
      [id.data, body.data.name, note ?? null],
    );
    if (body.data.price != null && lead.customer_approved_vendor_id) {
      await pool.query(
        `update public.lead_notifications
            set quoted_price = $3
          where lead_id = $1 and vendor_id = $2`,
        [id.data, lead.customer_approved_vendor_id, body.data.price],
      );
    }
    const refreshed = (
      await pool.query(
        `select l.*, n.quoted_price::float as amount,
                coalesce(v.business_name, v.owner_name) as vendor_name
           from public.leads l
           left join public.vendors v on v.user_id = l.customer_approved_vendor_id
           left join public.lead_notifications n
             on n.lead_id = l.id and n.vendor_id = l.customer_approved_vendor_id
          where l.id = $1`,
        [id.data],
      )
    ).rows[0];
    return ok(res, { lead: refreshed });
  }),
);

leadsRouter.get(
  "/:id/messages",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid lead id");
    const { data, error } = await req.userClient!
      .from("lead_messages")
      .select("*")
      .eq("lead_id", id.data)
      .order("created_at", { ascending: true })
      .limit(500);
    if (error) {
      const { tableMissing, listMemMessages } = await import("../lib/memory.js");
      if (tableMissing(error)) return ok(res, { messages: listMemMessages(id.data), seeded: true });
      return fail(res, 400, error.message);
    }
    return ok(res, { messages: data ?? [] });
  }),
);

leadsRouter.post(
  "/:id/messages",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid lead id");
    const parsed = MessageSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    if (!parsed.data.body?.trim() && !parsed.data.image_url) return fail(res, 400, "Message is empty");
    let ctx;
    try {
      ctx = await chatContext(id.data, req.userId!, parsed.data.recipient_id);
    } catch (err) {
      if (err instanceof ChatError) return fail(res, err.status, err.message);
      throw err;
    }
    const message = await insertMessage(ctx, {
      kind: parsed.data.image_url ? "image" : "text",
      body: parsed.data.body?.trim() || null,
      image_url: parsed.data.image_url ?? null,
    });
    return ok(res, { message });
  }),
);

const TRACK_COLS = [
  "cancel_reason text",
  "cancelled_at timestamptz",
  "carrier text",
  "tracking_number text",
  "shipment_status text",
  "eta_text text",
  "shipment_provider text",
  "delivered_at timestamptz",
];

let trackingSchema: Promise<void> | null = null;

/** Idempotent columns/tables for courier, cancel, and return. Safe to run on every boot. */
function ensureOrderTrackingSchema() {
  if (!trackingSchema) {
    trackingSchema = applyOrderTrackingSchema().catch((err) => {
      trackingSchema = null;
      throw err;
    });
  }
  return trackingSchema;
}

async function applyOrderTrackingSchema() {
  await ensureVendorSchema();
  const pool = getPool();
  const runDdl = async (sql: string) => {
    try {
      await pool.query(sql);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/must be owner|permission denied|already exists/i.test(msg)) return;
      throw err;
    }
  };
  for (const col of TRACK_COLS) {
    await runDdl(`alter table public.leads add column if not exists ${col}`);
  }
  await runDdl(
    `create table if not exists public.order_return_requests (
      id uuid primary key default gen_random_uuid(),
      order_id uuid not null,
      order_kind text not null,
      customer_id uuid not null,
      kind text not null,
      reason text not null,
      photo_urls text[] not null default '{}',
      status text not null default 'requested',
      created_at timestamptz not null default now()
    )`,
  );
  await runDdl(
    `create unique index if not exists order_return_requests_order_uidx on public.order_return_requests (order_id)`,
  );
  await runDdl(
    `create index if not exists order_return_requests_customer_idx on public.order_return_requests (customer_id, created_at desc)`,
  );
  for (const col of TRACK_COLS) {
    await runDdl(`alter table public.shop_orders add column if not exists ${col}`);
  }
}

async function ownLead(leadId: string, userId: string) {
  await ensureOrderTrackingSchema();
  const { rows } = await getPool().query(`select * from public.leads where id = $1 and customer_id = $2`, [leadId, userId]);
  return rows[0] ?? null;
}

const OPEN_LEAD_STATUSES = ["placed", "new", "pending", "accepted"];
const DONE_STATUSES = ["completed", "delivered", "done"];
const BLOCKING_PROGRESS = ["on_the_way", "arrived", "working", "completed"];
const PhotoUrl = z
  .string()
  .trim()
  .max(500)
  .refine((s) => /^https?:\/\//i.test(s), "Photo must be an uploaded image");

function withinReturnWindow(row: { delivered_at?: unknown; updated_at?: unknown }) {
  const stamp = row.delivered_at ?? row.updated_at;
  if (!stamp) return false;
  const t = new Date(String(stamp)).getTime();
  return Number.isFinite(t) && Date.now() - t < 7 * 864e5;
}

async function leadById(id: string) {
  const { rows } = await getPool().query(
    `select id, customer_id, status, customer_approved_vendor_id, accepted_vendor_ids, delivered_at, updated_at
       from public.leads where id = $1`,
    [id],
  );
  return rows[0] as
    | {
        id: string;
        customer_id: string;
        status: string;
        customer_approved_vendor_id: string | null;
        accepted_vendor_ids: string[] | null;
        delivered_at: string | null;
        updated_at: string | null;
      }
    | undefined;
}

async function shopById(id: string) {
  const { rows } = await getPool().query(
    `select id, customer_id, vendor_id, status, delivered_at, updated_at from public.shop_orders where id = $1`,
    [id],
  );
  return rows[0] as
    | {
        id: string;
        customer_id: string;
        vendor_id: string | null;
        status: string;
        delivered_at: string | null;
        updated_at: string | null;
      }
    | undefined;
}

function ownerFail(res: Parameters<typeof fail>[0], row: { customer_id?: string } | undefined, userId: string) {
  if (!row) return fail(res, 404, "Order not found");
  if (row.customer_id !== userId) return fail(res, 403, "Not your order");
  return null;
}

async function progressStarted(leadId: string) {
  const { rows } = await getPool().query(
    `select 1 from public.vendor_status_updates
      where lead_id = $1 and status_key = any($2::text[])
      limit 1`,
    [leadId, BLOCKING_PROGRESS],
  );
  return rows.length > 0;
}

function isUnique(err: unknown) {
  return typeof err === "object" && err != null && "code" in err && (err as { code?: string }).code === "23505";
}

async function insertReturn(orderId: string, orderKind: string, userId: string, kind: string, reason: string, photos: string[]) {
  const { rows } = await getPool().query(
    `insert into public.order_return_requests (order_id, order_kind, customer_id, kind, reason, photo_urls, status)
     values ($1, $2, $3, $4, $5, $6::text[], 'requested')
     returning id, kind, reason, status, created_at`,
    [orderId, orderKind, userId, kind, reason, photos],
  );
  return rows[0];
}

async function hasReturn(orderId: string, userId: string) {
  const { rows } = await getPool().query(
    `select id from public.order_return_requests where order_id = $1 and customer_id = $2 limit 1`,
    [orderId, userId],
  );
  return Boolean(rows[0]);
}

async function saveReview(
  orderId: string,
  vendorId: string,
  customerId: string,
  stars: number,
  comment: string | null,
) {
  const pool = getPool();
  const client = await pool.connect();
  try {
    await client.query("begin");
    const { rows } = await client.query(
      `insert into public.vendor_reviews (lead_id, vendor_id, customer_id, stars, comment, tags)
       values ($1, $2, $3, $4, $5, '{}')
       on conflict (lead_id, vendor_id) do update
         set stars = excluded.stars, comment = excluded.comment, updated_at = now()
       returning stars, comment, created_at`,
      [orderId, vendorId, customerId, stars, comment],
    );
    await client.query(
      `update public.vendors v
          set rating_avg = s.avg, rating_count = s.n
         from (
           select round(avg(stars)::numeric, 2) as avg, count(*)::int as n
             from public.vendor_reviews where vendor_id = $1
         ) s
        where v.user_id = $1`,
      [vendorId],
    );
    await client.query("commit");
    return rows[0];
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

const CancelBody = z.object({ reason: z.string().trim().min(1).max(160) });
const ReturnBody = z.object({
  kind: z.enum(["return", "exchange"]),
  reason: z.string().trim().min(1).max(200),
  photo_urls: z.array(PhotoUrl).max(4).optional(),
});
const ReviewBody = z.object({
  stars: z.number().int().min(1).max(5),
  comment: z.string().trim().max(1000).optional(),
});

leadsRouter.post(
  "/:id/cancel",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid order id");
    const body = CancelBody.safeParse(req.body);
    if (!body.success) return zodFail(res, body.error);
    await ensureOrderTrackingSchema();
    const row = await leadById(id.data);
    const denied = ownerFail(res, row, req.userId!);
    if (denied) return denied;
    if (!OPEN_LEAD_STATUSES.includes(String(row!.status)) || (await progressStarted(id.data))) {
      return fail(res, 409, "This order can no longer be cancelled");
    }
    const { rows } = await getPool().query(
      `update public.leads
          set status = 'cancelled', cancel_reason = $3, cancelled_at = now(), updated_at = now()
        where id = $1 and customer_id = $2
          and status = any($4::text[])
          and not exists (
            select 1 from public.vendor_status_updates su
             where su.lead_id = public.leads.id and su.status_key = any($5::text[])
          )
        returning id, status, cancel_reason`,
      [id.data, req.userId, body.data.reason, OPEN_LEAD_STATUSES, BLOCKING_PROGRESS],
    );
    if (!rows[0]) return fail(res, 409, "This order can no longer be cancelled");
    return ok(res, { order: rows[0], cancellable: false });
  }),
);

leadsRouter.post(
  "/shop-orders/:id/cancel",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid order id");
    const body = CancelBody.safeParse(req.body);
    if (!body.success) return zodFail(res, body.error);
    await ensureOrderTrackingSchema();
    const row = await shopById(id.data);
    const denied = ownerFail(res, row, req.userId!);
    if (denied) return denied;
    if (row!.status !== "new") return fail(res, 409, "This order can no longer be cancelled");
    const { rows } = await getPool().query(
      `update public.shop_orders
          set status = 'cancelled', cancel_reason = $3, cancelled_at = now(), updated_at = now()
        where id = $1 and customer_id = $2 and status = 'new'
        returning id, status, cancel_reason`,
      [id.data, req.userId, body.data.reason],
    );
    if (!rows[0]) return fail(res, 409, "This order can no longer be cancelled");
    return ok(res, { order: rows[0], cancellable: false });
  }),
);

leadsRouter.post(
  "/:id/return",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid order id");
    const body = ReturnBody.safeParse(req.body ?? {});
    if (!body.success) return zodFail(res, body.error);
    await ensureOrderTrackingSchema();
    const row = await leadById(id.data);
    const denied = ownerFail(res, row, req.userId!);
    if (denied) return denied;
    if (!DONE_STATUSES.includes(String(row!.status)) || !withinReturnWindow(row!) || (await hasReturn(id.data, req.userId!))) {
      return fail(res, 409, "This order is not open for return or exchange");
    }
    try {
      const request = await insertReturn(id.data, "lead", req.userId!, body.data.kind, body.data.reason, body.data.photo_urls ?? []);
      return ok(res, { request }, 201);
    } catch (err) {
      if (isUnique(err)) return fail(res, 409, "A return or exchange request is already saved");
      throw err;
    }
  }),
);

leadsRouter.post(
  "/shop-orders/:id/return",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid order id");
    const body = ReturnBody.safeParse(req.body ?? {});
    if (!body.success) return zodFail(res, body.error);
    await ensureOrderTrackingSchema();
    const row = await shopById(id.data);
    const denied = ownerFail(res, row, req.userId!);
    if (denied) return denied;
    if (!DONE_STATUSES.includes(String(row!.status)) || !withinReturnWindow(row!) || (await hasReturn(id.data, req.userId!))) {
      return fail(res, 409, "This order is not open for return or exchange");
    }
    const note = body.data.reason.trim().slice(0, 1000);
    const updated = await getPool().query(
      `update public.shop_orders
          set status = 'refund_requested',
              note = $3,
              updated_at = now()
        where id = $1
          and customer_id = $2
          and status = any($4::text[])
        returning id, status, note`,
      [id.data, req.userId!, note, DONE_STATUSES],
    );
    if (!updated.rows[0]) return fail(res, 409, "This order is not open for return or exchange");
    try {
      const request = await insertReturn(id.data, "shop", req.userId!, body.data.kind, body.data.reason, body.data.photo_urls ?? []);
      return ok(res, { request, status: "refund_requested" }, 201);
    } catch (err) {
      if (isUnique(err)) return ok(res, { status: "refund_requested" }, 201);
      throw err;
    }
  }),
);

leadsRouter.post(
  "/:id/review",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid order id");
    const body = ReviewBody.safeParse(req.body);
    if (!body.success) return zodFail(res, body.error);
    await ensureOrderTrackingSchema();
    const row = await leadById(id.data);
    const denied = ownerFail(res, row, req.userId!);
    if (denied) return denied;
    if (!DONE_STATUSES.includes(String(row!.status))) return fail(res, 409, "You can review once the order is complete");
    const accepted = row!.accepted_vendor_ids ?? [];
    const vendorId = row!.customer_approved_vendor_id ?? (accepted.length === 1 ? accepted[0] : null);
    if (!vendorId) return fail(res, 409, "No vendor to rate");
    const review = await saveReview(id.data, vendorId, req.userId!, body.data.stars, body.data.comment ?? null);
    return ok(res, { review, reward: null });
  }),
);

leadsRouter.post(
  "/shop-orders/:id/review",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid order id");
    const body = ReviewBody.safeParse(req.body);
    if (!body.success) return zodFail(res, body.error);
    await ensureOrderTrackingSchema();
    const row = await shopById(id.data);
    const denied = ownerFail(res, row, req.userId!);
    if (denied) return denied;
    if (!DONE_STATUSES.includes(String(row!.status))) return fail(res, 409, "You can review once the order is complete");
    if (!row!.vendor_id) return fail(res, 409, "No vendor to rate");
    const review = await saveReview(id.data, row!.vendor_id, req.userId!, body.data.stars, body.data.comment ?? null);
    return ok(res, { review, reward: null });
  }),
);

leadsRouter.get(
  "/:id/vendors",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid lead id");
    const lead = await ownLead(id.data, req.userId!);
    if (!lead) return fail(res, 404, "Lead not found");
    const pool = getPool();
    const dist = distanceSql("$2::float8", "$3::float8", "coalesce(v.live_lat, v.lat)", "coalesce(v.live_lng, v.lng)");
    const { rows: vendors } = await pool.query(
      `select v.user_id as vendor_id, v.business_name, v.owner_name, v.avatar_url, v.cover_image_url,
              v.city, v.address,
              coalesce(v.verified, false) as verified, coalesce(v.is_premium, false) as is_premium,
              v.whatsapp as phone, v.whatsapp, v.trade, n.responded_at as accepted_at, n.quoted_price,
              coalesce(v.live_lat, v.lat) as lat, coalesce(v.live_lng, v.lng) as lng, v.rating_avg, v.rating_count, v.is_online,
              case when $2::float8 is null or coalesce(v.live_lat, v.lat) is null then null else ${dist} end as distance_km,
              pr.price_min, pr.price_max
         from public.vendors v
         left join public.lead_notifications n on n.lead_id = $1 and n.vendor_id = v.user_id
         left join lateral (
           select min(m.price_min) as price_min, max(m.price_max) as price_max
             from public.vendor_item_mappings m join public.catalog_items ci on ci.id = m.item_id
            where m.vendor_id = v.user_id and coalesce(m.is_active, true)
              and (ci.id = any($4::uuid[]) or ci.category_id = $5::uuid)) pr on true
        where v.user_id = any($6::uuid[])
        order by n.responded_at nulls last`,
      [id.data, lead.lat ?? null, lead.lng ?? null, lead.item_ids ?? [], lead.sub_category_id ?? null, lead.accepted_vendor_ids ?? []],
    );
    const { rows: counts } = await pool.query(
      `select count(*)::int as notified, count(*) filter (where status = 'pending')::int as pending
         from public.lead_notifications where lead_id = $1`,
      [id.data],
    );
    let progress: unknown[] = [];
    try {
      const found = await pool.query(
        `select vendor_id, status_key, created_at from public.vendor_status_updates
          where lead_id = $1 and status_key is not null order by created_at`,
        [id.data],
      );
      progress = found.rows;
    } catch {
      progress = [];
    }
    return ok(res, {
      lead: {
        id: lead.id,
        status: lead.status,
        accepted_count: lead.accepted_count ?? vendors.length,
        search_radius_km: lead.search_radius_km,
        approved_vendor_id: lead.customer_approved_vendor_id,
        is_marketplace: lead.is_marketplace === true,
        created_at: lead.created_at,
        lat: lead.lat,
        lng: lead.lng,
        address: lead.address,
      },
      notified: counts[0]?.notified ?? 0,
      pending: counts[0]?.pending ?? 0,
      vendors,
      progress,
    });
  }),
);

leadsRouter.post(
  "/:id/approve",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const body = z.object({ vendor_id: z.string().uuid() }).safeParse(req.body);
    if (!id.success) return fail(res, 400, "Invalid lead id");
    if (!body.success) return zodFail(res, body.error);
    const lead = await ownLead(id.data, req.userId!);
    if (!lead) return fail(res, 404, "Lead not found");
    if (!((lead.accepted_vendor_ids ?? []) as string[]).includes(body.data.vendor_id)) {
      return fail(res, 409, "This vendor has not accepted your request");
    }
    const ctx = await chatContext(id.data, req.userId!, body.data.vendor_id);
    await approveVendor(ctx, body.data.vendor_id);
    const { rows } = await getPool().query(`select * from public.leads where id = $1`, [id.data]);
    return ok(res, { lead: rows[0] });
  }),
);

leadsRouter.post(
  "/:id/expand",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const body = z.object({ radius_km: z.number().min(1).max(100) }).safeParse(req.body);
    if (!id.success) return fail(res, 400, "Invalid lead id");
    if (!body.success) return zodFail(res, body.error);
    const lead = await ownLead(id.data, req.userId!);
    if (!lead) return fail(res, 404, "Lead not found");
    await getPool().query(
      `update public.leads set search_radius_km = $2, vendor_types = null, verified_only = false, updated_at = now() where id = $1`,
      [id.data, body.data.radius_km],
    );
    const match = await matchLeadToVendors(id.data);
    return ok(res, { match });
  }),
);

leadsRouter.get(
  "/:id",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid lead id");
    const { data: lead, error } = await req.userClient!.from("leads").select("*").eq("id", id.data).maybeSingle();
    if (error) {
      const { tableMissing, getMemLead } = await import("../lib/memory.js");
      if (tableMissing(error)) {
        const mem = getMemLead(id.data);
        if (mem) return ok(res, { lead: mem, seeded: true });
        return fail(res, 404, "Lead not found");
      }
      return fail(res, 400, error.message);
    }
    if (lead) return ok(res, { lead });
    const { data: brief } = await req.userClient!.rpc("get_pending_lead_brief", { p_lead_id: id.data });
    const row = Array.isArray(brief) ? brief[0] : brief;
    if (!row) return fail(res, 404, "Lead not found");
    return ok(res, { lead: row, brief: true });
  }),
);
