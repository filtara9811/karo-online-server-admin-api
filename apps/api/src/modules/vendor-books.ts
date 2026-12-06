import { Router } from "express";
import { z } from "zod";
import { asyncHandler, fail, ok, zodFail } from "../lib/respond.js";
import { getPool } from "../lib/pg-client.js";
import { requireAuth } from "../middleware/auth.js";

export const vendorBooksRouter = Router();
vendorBooksRouter.use(requireAuth);

const q = (sql: string, params: unknown[] = []) => getPool().query(sql, params);
const uuid = z.string().uuid();
const optStr = (max = 500) => z.string().trim().max(max).nullable().optional();

const round2 = (v: unknown) => Math.round((Number(v) || 0) * 100) / 100;

function shapeKhata(row: Record<string, unknown>) {
  return { ...row, amount: round2(row.amount) };
}

function shapeKharcha(row: Record<string, unknown>) {
  return { ...row, amount: round2(row.amount) };
}

const KhataCreateSchema = z.object({
  party_name: z.string().trim().min(1, "Party name is required").max(160),
  party_phone: optStr(30),
  direction: z.enum(["received", "given"]),
  amount: z.coerce.number().finite().positive("Amount must be greater than 0").max(100_000_000),
  note: optStr(500),
});

const KhataPatchSchema = KhataCreateSchema.partial().refine(
  (data) => Object.values(data).some((v) => v !== undefined),
  "At least one field is required",
);

const SpentAtSchema = z
  .union([z.string().trim().min(4).max(64), z.number().finite()])
  .nullable()
  .optional()
  .transform((val, ctx) => {
    if (val === undefined || val === null || val === "") return undefined;
    const d = new Date(val);
    if (Number.isNaN(d.getTime())) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid spent_at timestamp" });
      return z.NEVER;
    }
    return d.toISOString();
  });

const KharchaCreateSchema = z.object({
  title: z.string().trim().min(1, "Title is required").max(160),
  category: optStr(80),
  amount: z.coerce.number().finite().positive("Amount must be greater than 0").max(100_000_000),
  payment_mode: optStr(40),
  note: optStr(1000),
  spent_at: SpentAtSchema,
});

const KharchaPatchSchema = KharchaCreateSchema.partial().refine(
  (data) => Object.values(data).some((v) => v !== undefined),
  "At least one field is required",
);

// ── Khata Book ──────────────────────────────────────────────────────────────

vendorBooksRouter.get(
  "/khata",
  asyncHandler(async (req, res) => {
    const vendorId = req.userId!;
    const [list, sums] = await Promise.all([
      q(
        `select id, vendor_id, party_name, party_phone, direction, amount, note, created_at, updated_at
           from public.khata_entries
          where vendor_id = $1
          order by created_at desc
          limit 500`,
        [vendorId],
      ),
      q(
        `select coalesce(sum(amount) filter (where direction = 'received'), 0)::float8 as received,
                coalesce(sum(amount) filter (where direction = 'given'), 0)::float8 as given
           from public.khata_entries
          where vendor_id = $1`,
        [vendorId],
      ),
    ]);
    const received = round2(sums.rows[0]?.received);
    const given = round2(sums.rows[0]?.given);
    return ok(res, {
      entries: list.rows.map(shapeKhata),
      summary: {
        received,
        given,
        balance: round2(received - given),
      },
    });
  }),
);

vendorBooksRouter.post(
  "/khata",
  asyncHandler(async (req, res) => {
    const parsed = KhataCreateSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const b = parsed.data;
    const { rows } = await q(
      `insert into public.khata_entries (vendor_id, party_name, party_phone, direction, amount, note)
       values ($1, $2, $3, $4, $5, $6)
       returning id, vendor_id, party_name, party_phone, direction, amount, note, created_at, updated_at`,
      [req.userId!, b.party_name, b.party_phone || null, b.direction, b.amount, b.note || null],
    );
    return ok(res, { entry: shapeKhata(rows[0]) }, 201);
  }),
);

vendorBooksRouter.patch(
  "/khata/:id",
  asyncHandler(async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid khata entry id");
    const parsed = KhataPatchSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const body = parsed.data as Record<string, unknown>;
    const cols = Object.keys(body).filter((k) => body[k] !== undefined);
    const setSql = cols.map((c, i) => `"${c}" = $${i + 3}`).join(", ");
    const values = cols.map((c) => {
      const v = body[c];
      return v === "" && (c === "party_phone" || c === "note") ? null : v;
    });
    const { rows } = await q(
      `update public.khata_entries
          set ${setSql}, updated_at = now()
        where id = $1 and vendor_id = $2
        returning id, vendor_id, party_name, party_phone, direction, amount, note, created_at, updated_at`,
      [id.data, req.userId!, ...values],
    );
    if (!rows[0]) return fail(res, 404, "Khata entry not found");
    return ok(res, { entry: shapeKhata(rows[0]) });
  }),
);

vendorBooksRouter.delete(
  "/khata/:id",
  asyncHandler(async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid khata entry id");
    const { rows } = await q(
      `delete from public.khata_entries
        where id = $1 and vendor_id = $2
        returning id`,
      [id.data, req.userId!],
    );
    if (!rows[0]) return fail(res, 404, "Khata entry not found");
    return ok(res, { deleted: rows[0].id });
  }),
);

// ── Kharcha Book ────────────────────────────────────────────────────────────

vendorBooksRouter.get(
  "/kharcha",
  asyncHandler(async (req, res) => {
    const vendorId = req.userId!;
    const [list, sums] = await Promise.all([
      q(
        `select id, vendor_id, title, category, amount, payment_mode, note, spent_at, created_at, updated_at
           from public.kharcha_entries
          where vendor_id = $1
          order by spent_at desc, created_at desc
          limit 500`,
        [vendorId],
      ),
      q(
        `select coalesce(sum(amount), 0)::float8 as total,
                coalesce(sum(amount) filter (
                  where (spent_at at time zone 'Asia/Kolkata')::date = (now() at time zone 'Asia/Kolkata')::date
                ), 0)::float8 as today,
                coalesce(sum(amount) filter (
                  where date_trunc('month', spent_at at time zone 'Asia/Kolkata') = date_trunc('month', now() at time zone 'Asia/Kolkata')
                ), 0)::float8 as month
           from public.kharcha_entries
          where vendor_id = $1`,
        [vendorId],
      ),
    ]);
    return ok(res, {
      entries: list.rows.map(shapeKharcha),
      summary: {
        total: round2(sums.rows[0]?.total),
        today: round2(sums.rows[0]?.today),
        month: round2(sums.rows[0]?.month),
      },
    });
  }),
);

vendorBooksRouter.post(
  "/kharcha",
  asyncHandler(async (req, res) => {
    const parsed = KharchaCreateSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const b = parsed.data;
    const category = b.category && b.category.length > 0 ? b.category : "general";
    const paymentMode = b.payment_mode && b.payment_mode.length > 0 ? b.payment_mode : "cash";
    const { rows } = await q(
      `insert into public.kharcha_entries (vendor_id, title, category, amount, payment_mode, note, spent_at)
       values ($1, $2, $3, $4, $5, $6, coalesce($7::timestamptz, now()))
       returning id, vendor_id, title, category, amount, payment_mode, note, spent_at, created_at, updated_at`,
      [req.userId!, b.title, category, b.amount, paymentMode, b.note || null, b.spent_at ?? null],
    );
    return ok(res, { entry: shapeKharcha(rows[0]) }, 201);
  }),
);

vendorBooksRouter.patch(
  "/kharcha/:id",
  asyncHandler(async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid kharcha entry id");
    const parsed = KharchaPatchSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const body = parsed.data as Record<string, unknown>;
    const cols = Object.keys(body).filter((k) => body[k] !== undefined);
    const setSql = cols
      .map((c, i) => (c === "spent_at" ? `"spent_at" = $${i + 3}::timestamptz` : `"${c}" = $${i + 3}`))
      .join(", ");
    const values = cols.map((c) => {
      const v = body[c];
      if (v === "" && c === "note") return null;
      if ((v === "" || v === null) && c === "category") return "general";
      if ((v === "" || v === null) && c === "payment_mode") return "cash";
      return v;
    });
    const { rows } = await q(
      `update public.kharcha_entries
          set ${setSql}, updated_at = now()
        where id = $1 and vendor_id = $2
        returning id, vendor_id, title, category, amount, payment_mode, note, spent_at, created_at, updated_at`,
      [id.data, req.userId!, ...values],
    );
    if (!rows[0]) return fail(res, 404, "Kharcha entry not found");
    return ok(res, { entry: shapeKharcha(rows[0]) });
  }),
);

vendorBooksRouter.delete(
  "/kharcha/:id",
  asyncHandler(async (req, res) => {
    const id = uuid.safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid kharcha entry id");
    const { rows } = await q(
      `delete from public.kharcha_entries
        where id = $1 and vendor_id = $2
        returning id`,
      [id.data, req.userId!],
    );
    if (!rows[0]) return fail(res, 404, "Kharcha entry not found");
    return ok(res, { deleted: rows[0].id });
  }),
);
