import { Router } from "express";
import { z } from "zod";
import { asyncHandler, fail, ok, serviceUnavailable, zodFail } from "../lib/respond.js";
import { hasServiceRole } from "../config/env.js";
import { ensureVendorSchema } from "../lib/apply-vendor-schema.js";
import { getPool } from "../lib/pg-client.js";
import { addDeskItem, addOnboardingKyc, createOnboarding, decideReview, last10, mapStaffQr, readQrCode, requestQrStock, requireActiveStaff, resolveStaffTicket, setDuty, staffHome, taskWork, testStaffQr } from "../lib/staff-ops.js";
import { sendOtp, verifyOtp } from "../lib/otp.js";
import { getServiceRoleClient } from "../lib/supabase.js";
import { requireAuth } from "../middleware/auth.js";

export const staffRouter = Router();
staffRouter.use(requireAuth);
staffRouter.use((_req, _res, next) => {
  ensureVendorSchema().then(() => next(), next);
});

async function myStaffId(req: import("express").Request): Promise<string | null> {
  const { data } = await req.userClient!.from("staff_profiles").select("id").eq("user_id", req.userId!).maybeSingle();
  return data?.id ?? null;
}

staffRouter.get(
  "/home",
  asyncHandler(async (req, res) => {
    return ok(res, await staffHome(req.userId!));
  }),
);

const PointSchema = z.object({
  latitude: z.number().finite().optional(),
  longitude: z.number().finite().optional(),
  lat: z.number().finite().optional(),
  lng: z.number().finite().optional(),
});

function readPoint(body: { latitude?: number; longitude?: number; lat?: number; lng?: number }) {
  const lat = body.latitude ?? body.lat;
  const lng = body.longitude ?? body.lng;
  if (lat == null || lng == null) return null;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

let locationColumns: Promise<void> | null = null;

function ensureStaffLocationColumns() {
  locationColumns ??= getPool()
    .query(
      `alter table public.staff_profiles
         add column if not exists latitude double precision,
         add column if not exists longitude double precision,
         add column if not exists lat double precision,
         add column if not exists lng double precision`,
    )
    .then(
      () => undefined,
      (err) => {
        const msg = err instanceof Error ? err.message : String(err);
        if (/must be owner|permission denied|already exists/i.test(msg)) return undefined;
        locationColumns = null;
        throw err;
      },
    );
  return locationColumns;
}

async function saveOwnLocation(userId: string, lat: number, lng: number, onlyOnDuty: boolean) {
  await ensureStaffLocationColumns();
  const { rows } = await getPool().query(
    `update public.staff_profiles
        set latitude = $2,
            longitude = $3,
            lat = $2,
            lng = $3
      where user_id = $1
        and ($4::boolean = false or on_duty = true)
        and coalesce(staff_status, 'active') <> 'suspended'
      returning id, latitude, longitude, lat, lng, on_duty`,
    [userId, lat, lng, onlyOnDuty],
  );
  return rows[0] ?? null;
}

staffRouter.post(
  "/duty",
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        on: z.boolean(),
        latitude: z.number().finite().optional(),
        longitude: z.number().finite().optional(),
        lat: z.number().finite().optional(),
        lng: z.number().finite().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const staff = await setDuty(req.userId!, parsed.data.on);
    if (!staff) return fail(res, 404, "Staff profile not found");
    const point = parsed.data.on ? readPoint(parsed.data) : null;
    const located = point ? await saveOwnLocation(req.userId!, point.lat, point.lng, false) : null;
    return ok(res, { staff: located ? { ...staff, ...located } : staff });
  }),
);

staffRouter.post(
  "/location",
  asyncHandler(async (req, res) => {
    const parsed = PointSchema.safeParse(req.body ?? {});
    if (!parsed.success) return zodFail(res, parsed.error);
    const point = readPoint(parsed.data);
    if (!point) return ok(res, { saved: false });
    const row = await saveOwnLocation(req.userId!, point.lat, point.lng, true);
    return ok(res, { saved: Boolean(row) });
  }),
);

staffRouter.post(
  "/vendor-otp/send",
  asyncHandler(async (req, res) => {
    const parsed = z.object({ phone: z.string().min(10).max(16) }).safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const phone = last10(parsed.data.phone);
    if (phone.length !== 10) return fail(res, 400, "Enter a 10-digit mobile number");
    const sent = await sendOtp({ phone, channel: "sms" });
    if (!sent.ok) return fail(res, 400, "error" in sent ? String(sent.error) : "OTP send failed");
    const otpCode = "otp_code" in sent ? sent.otp_code : undefined;
    return ok(res, { sent: true, ...(otpCode ? { otp_code: otpCode } : {}) });
  }),
);

staffRouter.post(
  "/vendor-otp/check",
  asyncHandler(async (req, res) => {
    const parsed = z.object({ phone: z.string().min(10).max(16), code: z.string().min(4).max(8) }).safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const phone = last10(parsed.data.phone);
    const checked = await verifyOtp({ phone, code: parsed.data.code });
    if (!checked.ok) return fail(res, 400, checked.error ?? "Wrong OTP");
    return ok(res, { verified: true });
  }),
);

staffRouter.post(
  "/onboard",
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        business_name: z.string().trim().min(2).max(160),
        owner_name: z.string().trim().max(120).optional(),
        phone: z.string().trim().min(10).max(16),
        category: z.string().trim().max(80).optional(),
        address: z.string().trim().max(300).optional(),
        lat: z.number().optional(),
        lng: z.number().optional(),
        source: z.enum(["manual", "ocr", "link"]),
        photo_out_url: z.string().max(1000).optional(),
        photo_in_url: z.string().max(1000).optional(),
        kyc_aadhaar_url: z.string().max(1000).optional(),
        kyc_pan_url: z.string().max(1000).optional(),
        kyc_gst_url: z.string().max(1000).optional(),
        otp_verified: z.boolean().optional(),
        confirm_similar: z.boolean().optional(),
        seller_type: z.enum(["service", "product", "other"]).optional(),
        photo_slots: z
          .array(
            z.object({
              name: z.enum(["Board", "Inside", "Card", "Product", "Banner"]),
              url: z.string().trim().min(1).max(1000),
            }),
          )
          .max(5)
          .optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const result = await createOnboarding(req.userId!, {
      business_name: parsed.data.business_name,
      owner_name: parsed.data.owner_name,
      phone: parsed.data.phone,
      category: parsed.data.category,
      address: parsed.data.address,
      lat: parsed.data.lat,
      lng: parsed.data.lng,
      source: parsed.data.source,
      photo_out_url: parsed.data.photo_out_url,
      photo_in_url: parsed.data.photo_in_url,
      kyc_aadhaar_url: parsed.data.kyc_aadhaar_url,
      kyc_pan_url: parsed.data.kyc_pan_url,
      kyc_gst_url: parsed.data.kyc_gst_url,
      otp_verified: parsed.data.otp_verified,
      confirm_similar: parsed.data.confirm_similar,
    });
    if (!result.ok) return fail(res, 400, result.error);
    const flags = await ensureStaffColumns();
    const staff = await requireActiveStaff(req.userId!);
    const onboardingId = result.onboarding?.id;
    if (staff && onboardingId) {
      if (flags.slots && parsed.data.photo_slots) {
        await getPool().query(
          `update public.staff_onboardings set photo_slots = $3::jsonb where id = $1 and staff_id = $2`,
          [onboardingId, staff.id, JSON.stringify(parsed.data.photo_slots)],
        );
      }
      if (flags.seller && parsed.data.seller_type) {
        await getPool().query(
          `update public.staff_onboardings set seller_type = $3 where id = $1 and staff_id = $2`,
          [onboardingId, staff.id, parsed.data.seller_type],
        );
      }
    }
    return ok(res, result, 201);
  }),
);

staffRouter.get(
  "/history",
  asyncHandler(async (req, res) => {
    const staff = await requireActiveStaff(req.userId!);
    if (!staff) return fail(res, 403, "Staff profile is not active");
    const flags = await ensureStaffColumns();
    const sellerCol = flags.seller ? "o.seller_type" : "null::text";
    const slotsCol = flags.slots ? "o.photo_slots" : "null::jsonb";
    const stickerMatch = flags.onboarding
      ? `(c.onboarding_id = o.id or (c.onboarding_id is null and c.staff_id = o.staff_id and c.shop_name = o.business_name))`
      : `(c.staff_id = o.staff_id and c.shop_name = o.business_name)`;
    const { rows } = await getPool().query(
      `select o.id, o.business_name, o.owner_name, o.phone, o.category, o.address, o.source, o.status,
              o.created_at, o.photo_out_url, o.photo_in_url, o.kyc_aadhaar_url, o.kyc_pan_url, o.kyc_gst_url,
              o.otp_verified, coalesce(v.staff_bonus_paid, o.bonus_paid, false) as bonus_paid,
              ${sellerCol} as seller_type,
              ${slotsCol} as photo_slots,
              coalesce((
                select json_agg(json_build_object('code', c.code, 'shop_name', c.shop_name, 'mapped_at', c.mapped_at) order by c.mapped_at desc)
                  from public.staff_qr_codes c
                 where ${stickerMatch}
              ), '[]'::json) as stickers
         from public.staff_onboardings o
         left join public.vendors v on v.user_id = o.vendor_user_id
        where o.staff_id = $1
        order by o.created_at desc
        limit 100`,
      [staff.id],
    );
    return ok(res, { shops: rows });
  }),
);

staffRouter.post(
  "/stickers/map",
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        code: z.string().trim().min(4).max(200),
        onboarding_id: z.string().uuid(),
      })
      .safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const result = await mapBlankSticker(req.userId!, parsed.data.onboarding_id, parsed.data.code);
    if (result.error || !result.body) return fail(res, result.status, result.error || "Could not map sticker");
    return ok(res, result.body, result.status);
  }),
);

staffRouter.post(
  "/onboard/:id/kyc",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = z
      .object({
        kyc_aadhaar_url: z.string().max(1000).optional(),
        kyc_pan_url: z.string().max(1000).optional(),
        kyc_gst_url: z.string().max(1000).optional(),
      })
      .safeParse(req.body);
    if (!id.success || !parsed.success) return fail(res, 400, "Invalid KYC update");
    const result = await addOnboardingKyc(req.userId!, id.data, {
      aadhaar: parsed.data.kyc_aadhaar_url,
      pan: parsed.data.kyc_pan_url,
      gst: parsed.data.kyc_gst_url,
    });
    if (!result.ok) return fail(res, 400, result.error);
    return ok(res, result);
  }),
);

staffRouter.get(
  "/me",
  asyncHandler(async (req, res) => {
    const { data, error } = await req.userClient!.from("staff_profiles").select("*").eq("user_id", req.userId!).maybeSingle();
    if (error) return fail(res, 400, error.message);
    return ok(res, { staff: data });
  }),
);

staffRouter.get(
  "/tasks",
  asyncHandler(async (req, res) => {
    const sid = await myStaffId(req);
    if (!sid) return ok(res, { tasks: [] });
    const { data, error } = await req.userClient!
      .from("staff_tasks")
      .select("*")
      .eq("staff_id", sid)
      .order("assigned_at", { ascending: false });
    if (error) return fail(res, 400, error.message);
    return ok(res, { tasks: data ?? [] });
  }),
);

staffRouter.post(
  "/tasks/:id/status",
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        status: z.enum(["in_progress", "submitted"]),
        proof_urls: z.array(z.string()).optional(),
        result_note: z.string().max(500).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const sid = await myStaffId(req);
    if (!sid) return fail(res, 404, "Staff profile not found");
    if (parsed.data.status === "submitted") {
      const current = await getPool().query(`select task_type, qr_codes, target_count, done_count from public.staff_tasks where id = $1 and staff_id = $2`, [req.params.id, sid]);
      const task = current.rows[0];
      if (task?.task_type === "standee" && !(task.qr_codes?.length > 0)) {
        return fail(res, 400, "Kam se kam 1 QR scan karein");
      }
      if (task && Number(task.target_count) > 0 && Number(task.done_count) < Number(task.target_count)) {
        return fail(res, 400, `Abhi ${task.done_count}/${task.target_count} poora hua hai`);
      }
    }
    const { rows } = await getPool().query(
      `update public.staff_tasks
          set status = $3,
              submitted_at = case when $3 = 'submitted' then now() else submitted_at end,
              proof_urls = coalesce($4::text[], proof_urls),
              result_note = coalesce($5, result_note)
        where id = $1 and staff_id = $2
        returning id`,
      [req.params.id, sid, parsed.data.status, parsed.data.proof_urls ?? null, parsed.data.result_note ?? null],
    );
    if (!rows[0]) return fail(res, 404, "Task not found");
    return ok(res, { updated: true });
  }),
);

staffRouter.post(
  "/tasks/:id/qr",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = z.object({ code: z.string().min(4).max(200) }).safeParse(req.body);
    if (!id.success || !parsed.success) return fail(res, 400, "Invalid QR");
    const result = await mapStaffQr(req.userId!, id.data, parsed.data.code);
    if (!result.ok) return fail(res, 409, result.error);
    return ok(res, result);
  }),
);

staffRouter.post(
  "/tasks/:id/qr-test",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = z.object({ code: z.string().min(4).max(200) }).safeParse(req.body);
    if (!id.success || !parsed.success) return fail(res, 400, "Invalid QR");
    const result = await testStaffQr(req.userId!, id.data, parsed.data.code);
    if (!result.ok) return fail(res, 400, result.error);
    return ok(res, result);
  }),
);

staffRouter.get(
  "/tasks/:id/work",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid task");
    const result = await taskWork(req.userId!, id.data);
    if (!result.ok) return fail(res, 404, result.error);
    return ok(res, result);
  }),
);

staffRouter.post(
  "/tasks/:id/desk",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = z
      .object({
        title: z.string().min(2).max(160),
        parent_name: z.string().max(80).optional(),
        detail: z.string().max(500).optional(),
        status: z.string().max(40).optional(),
      })
      .safeParse(req.body);
    if (!id.success || !parsed.success) return fail(res, 400, "Invalid desk item");
    const result = await addDeskItem(req.userId!, id.data, {
      title: parsed.data.title,
      parentName: parsed.data.parent_name,
      detail: parsed.data.detail,
      status: parsed.data.status,
    });
    if (!result.ok) return fail(res, 400, result.error);
    return ok(res, result, 201);
  }),
);

staffRouter.post(
  "/tasks/:id/reviews/:reviewId",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const reviewId = z.string().uuid().safeParse(req.params.reviewId);
    const parsed = z.object({ hide: z.boolean() }).safeParse(req.body);
    if (!id.success || !reviewId.success || !parsed.success) return fail(res, 400, "Invalid review");
    const result = await decideReview(req.userId!, id.data, reviewId.data, parsed.data.hide);
    if (!result.ok) return fail(res, 400, result.error);
    return ok(res, result);
  }),
);

staffRouter.post(
  "/qr-stock/request",
  asyncHandler(async (req, res) => {
    const result = await requestQrStock(req.userId!);
    if (!result.ok) return fail(res, 404, result.error);
    return ok(res, result, 201);
  }),
);

staffRouter.post(
  "/tickets/:id/resolve",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = z.object({ note: z.string().max(500).optional() }).safeParse(req.body ?? {});
    if (!id.success || !parsed.success) return fail(res, 400, "Invalid ticket");
    const result = await resolveStaffTicket(req.userId!, id.data, parsed.data.note);
    if (!result.ok) return fail(res, 404, result.error);
    return ok(res, result);
  }),
);

staffRouter.get(
  "/wallet",
  asyncHandler(async (req, res) => {
    const sid = await myStaffId(req);
    if (!sid) return ok(res, { wallet: null, ledger: [] });
    const [{ data: wallet }, { data: ledger }] = await Promise.all([
      req.userClient!.from("staff_wallets").select("*").eq("staff_id", sid).maybeSingle(),
      req.userClient!.from("staff_wallet_ledger").select("*").eq("staff_id", sid).order("created_at", { ascending: false }).limit(50),
    ]);
    return ok(res, { wallet: wallet ?? null, ledger: ledger ?? [] });
  }),
);

staffRouter.post(
  "/wallet/withdraw",
  asyncHandler(async (req, res) => {
    const parsed = z.object({ amount_inr: z.number().min(500), upi_id: z.string().min(4).max(80) }).safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const sid = await myStaffId(req);
    if (!sid) return fail(res, 404, "Staff profile not found");
    const { data: w } = await req.userClient!.from("staff_wallets").select("balance_inr").eq("staff_id", sid).maybeSingle();
    if (!w || Number(w.balance_inr) < parsed.data.amount_inr) return fail(res, 400, "Insufficient balance");
    const { error } = await req.userClient!.from("staff_withdrawal_requests").insert({
      staff_id: sid,
      amount_inr: parsed.data.amount_inr,
      upi_id: parsed.data.upi_id,
      status: "pending",
    });
    if (error) return fail(res, 400, error.message);
    return ok(res, { requested: true });
  }),
);

staffRouter.post(
  "/signup",
  asyncHandler(async (req, res) => {
    await ensureVendorSchema();
    const parsed = z
      .object({
        name: z.string().min(2).max(100),
        email: z.string().email(),
        phone: z.string().min(6).max(20).optional(),
        note: z.string().max(500).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const { error } = await req.userClient!.from("staff_signup_requests").insert({
      name: parsed.data.name,
      email: parsed.data.email,
      phone: parsed.data.phone ?? null,
      note: parsed.data.note ?? null,
      user_id: req.userId,
      status: "pending",
    });
    if (error) return fail(res, 400, error.message);
    return ok(res, { submitted: true });
  }),
);

staffRouter.post(
  "/invite/accept",
  asyncHandler(async (req, res) => {
    if (!hasServiceRole()) return serviceUnavailable(res);
    const parsed = z.object({ token: z.string().min(8).max(64) }).safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const admin = getServiceRoleClient();
    const { data: inv } = await admin.from("staff_invites").select("*").eq("invite_token", parsed.data.token).maybeSingle();
    if (!inv || inv.used_at) return fail(res, 400, "Invite invalid or already used");
    if (new Date(inv.expires_at).getTime() < Date.now()) return fail(res, 400, "Invite expired");
    await admin.from("user_roles").upsert({ user_id: req.userId, role: "staff" }, { onConflict: "user_id,role" });
    await admin.from("staff_profiles").upsert(
      {
        user_id: req.userId,
        name: inv.name,
        email: inv.email ?? null,
        phone: inv.phone,
        payout_model: inv.payout_model,
        monthly_salary_inr: inv.monthly_salary_inr ?? 0,
        staff_status: "active",
        joined_at: new Date().toISOString(),
        approved_by: inv.invited_by,
        approved_at: new Date().toISOString(),
      },
      { onConflict: "user_id" },
    );
    await admin
      .from("staff_invites")
      .update({ used_at: new Date().toISOString(), staff_user_id: req.userId })
      .eq("id", inv.id);
    return ok(res, { accepted: true });
  }),
);

type StaffColumns = { slots: boolean; seller: boolean; onboarding: boolean };

let staffColumns: Promise<StaffColumns> | null = null;

function ensureStaffColumns(): Promise<StaffColumns> {
  staffColumns ??= (async () => {
    const pool = getPool();
    const add = async (sql: string) => {
      try {
        await pool.query(sql);
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : "unavailable";
        console.warn("[staff] column:", message);
        return false;
      }
    };
    const slots = await add(`alter table public.staff_onboardings add column if not exists photo_slots jsonb`);
    const seller = await add(`alter table public.staff_onboardings add column if not exists seller_type text`);
    const onboarding = await add(`alter table public.staff_qr_codes add column if not exists onboarding_id uuid`);
    return { slots, seller, onboarding };
  })();
  return staffColumns;
}

async function mapBlankSticker(userId: string, onboardingId: string, raw: string) {
  const staff = await requireActiveStaff(userId);
  if (!staff) return { status: 403, error: "Staff profile is not active", body: null };
  const code = readQrCode(raw);
  if (!code) return { status: 400, error: "Ye Karo QR nahi lagta. Code KO- jaisa hona chahiye.", body: null };
  const flags = await ensureStaffColumns();
  const client = await getPool().connect();
  try {
    await client.query("begin");
    const shop = await client.query(
      `select id, business_name from public.staff_onboardings where id = $1 and staff_id = $2`,
      [onboardingId, staff.id],
    );
    const owned = shop.rows[0];
    if (!owned) {
      await client.query("rollback");
      return { status: 404, error: "Shop not found", body: null };
    }
    const shopName = String(owned.business_name);
    const codeCols = flags.onboarding ? "code, shop_name, staff_id, onboarding_id" : "code, shop_name, staff_id";
    const existing = await client.query(`select ${codeCols} from public.staff_qr_codes where code = $1`, [code]);
    const prev = existing.rows[0] as { shop_name?: string; staff_id?: string; onboarding_id?: string } | undefined;
    if (prev) {
      await client.query("rollback");
      const sameStaff = String(prev.staff_id) === String(staff.id);
      return {
        status: 200,
        error: null,
        body: {
          already_mapped: true,
          mapped: false,
          code,
          shop_name: String(prev.shop_name || "dukaan"),
          onboarding_id: sameStaff ? prev.onboarding_id ?? null : null,
        },
      };
    }
    const stock = await client.query(
      `select staff_id, shop_name, mapped_at from public.staff_qr_stock where code = $1 for update`,
      [code],
    );
    const mine = stock.rows[0] as { staff_id?: string; shop_name?: string; mapped_at?: string } | undefined;
    if (mine && (mine.shop_name || mine.mapped_at)) {
      await client.query("rollback");
      return {
        status: 200,
        error: null,
        body: {
          already_mapped: true,
          mapped: false,
          code,
          shop_name: String(mine.shop_name || "pehle se juda hua sticker"),
          onboarding_id: null,
        },
      };
    }
    if (mine && String(mine.staff_id) !== String(staff.id)) {
      await client.query("rollback");
      return { status: 409, error: "Ye sticker aapke blank stock me nahi hai", body: null };
    }
    const inserted = flags.onboarding
      ? await client.query(
          `insert into public.staff_qr_codes (code, shop_name, staff_id, onboarding_id)
           values ($1, $2, $3, $4)
           on conflict (code) do nothing
           returning code`,
          [code, shopName, staff.id, onboardingId],
        )
      : await client.query(
          `insert into public.staff_qr_codes (code, shop_name, staff_id)
           values ($1, $2, $3)
           on conflict (code) do nothing
           returning code`,
          [code, shopName, staff.id],
        );
    if (!inserted.rows[0]) {
      const again = await client.query(`select shop_name from public.staff_qr_codes where code = $1`, [code]);
      await client.query("rollback");
      return {
        status: 200,
        error: null,
        body: {
          already_mapped: true,
          mapped: false,
          code,
          shop_name: String(again.rows[0]?.shop_name || "dukaan"),
          onboarding_id: null,
        },
      };
    }
    if (mine) {
      await client.query(
        `update public.staff_qr_stock
            set mapped_at = now(), shop_name = $2
          where code = $1 and staff_id = $3 and mapped_at is null and shop_name is null`,
        [code, shopName, staff.id],
      );
    } else {
      await client.query(
        `insert into public.staff_qr_stock (code, staff_id, shop_name, mapped_at)
         values ($1, $2, $3, now())
         on conflict (code) do nothing`,
        [code, staff.id, shopName],
      );
    }
    await client.query("commit");
    return {
      status: 201,
      error: null,
      body: { already_mapped: false, mapped: true, code, shop_name: shopName, onboarding_id: onboardingId },
    };
  } catch (err) {
    try {
      await client.query("rollback");
    } catch {
      /* the transaction is already closed */
    }
    throw err;
  } finally {
    client.release();
  }
}
