import { Router } from "express";
import { z } from "zod";
import { asyncHandler, fail, ok, zodFail } from "../lib/respond.js";
import { tryServiceRole } from "../lib/supabase.js";
import { parseListQuery } from "../lib/geo.js";
import { requireAuth } from "../middleware/auth.js";
import { requireAdmin } from "../middleware/admin.js";
import { seedSmsGateways } from "../lib/seed-admin.js";
import { getPool } from "../lib/pg-client.js";
import { approveDeskItem, assignTask, createStaffTicket, decideWithdrawal, grantStaff, issueQrStock, listPendingDesk, listQrRequests, listStaffWithdrawals, reviewTask } from "../lib/staff-ops.js";
import { settle } from "../lib/payments.js";
import { leadActivity, logLeadActivity } from "../lib/lead-activity.js";
import { checkGateway, decideRefund, financeSummary, listRefunds, rejectDeskItem, rejectOffer, sendBroadcast } from "../lib/admin-ops.js";
import { FcmConfigSchema, getFcmStatus, pushToUser, saveFcmConfig } from "../lib/push.js";
import {
  ADMIN_CRUD_TABLES,
  ApprovalSchema,
  BlockSchema,
  KycStatusSchema,
  LookupSchema,
  WalletSchema,
  adjustWallet,
  customerPatchSchema,
  getAdminStats,
  getUserFull,
  isAllowedTable,
  lookupUser,
  setKycStatus,
  setUserBlock,
  setVendorApproval,
  updateCustomerProfile,
  updateVendorProfile,
  vendorPatchSchema,
} from "../lib/admin-lookup.js";

export const adminRouter = Router();
adminRouter.use(requireAuth, requireAdmin);

adminRouter.get(
  "/me",
  asyncHandler(async (req, res) => {
    return ok(res, {
      roles: req.roles ?? [],
      userId: req.userId,
      email: req.authUser?.email ?? null,
      user: req.authUser,
    });
  }),
);

adminRouter.get(
  "/fcm",
  asyncHandler(async (_req, res) => ok(res, await getFcmStatus())),
);

adminRouter.put(
  "/fcm",
  asyncHandler(async (req, res) => {
    const parsed = FcmConfigSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const r = await saveFcmConfig(parsed.data);
    return r.ok ? ok(res, r) : fail(res, 400, r.error);
  }),
);

adminRouter.post(
  "/fcm/test",
  asyncHandler(async (req, res) => {
    const parsed = z.object({ phone: z.string().trim().regex(/^(\+?91)?\d{10}$/, "Enter a 10-digit mobile number") }).safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const { rows } = await getPool().query(
      `select id from public.local_users where right(regexp_replace(coalesce(phone, ''), '\\D', '', 'g'), 10) = $1 limit 1`,
      [parsed.data.phone.slice(-10)],
    );
    if (!rows[0]) return fail(res, 404, "No user with this phone number");
    const r = await pushToUser({
      userId: rows[0].id as string,
      title: "🔔 Test alert from Karo Online",
      body: "If your phone rang, new-request alerts are working.",
      highPriority: true,
      extraData: { kind: "direct_test" },
    });
    return ok(res, r);
  }),
);

adminRouter.get(
  "/stats",
  asyncHandler(async (req, res) => {
    return ok(res, await getAdminStats(req.userClient!));
  }),
);

const TABLE_ORDER: Record<string, string> = {
  maps_services: "priority",
  firebase_services: "priority",
  payment_gateways: "priority",
  cashfree_services: "priority",
  sms_gateways: "updated_at",
  whatsapp_providers: "updated_at",
  app_settings: "key",
};

const _noUpdatedAtTables = new Set<string>();

async function listTable(
  res: import("express").Response,
  sb: import("../lib/pg-client.js").DbClient,
  table: string,
  req: import("express").Request,
  searchCols: string[] = [],
) {
  const { limit, offset, q } = parseListQuery(req.query as Record<string, unknown>);
  const run = async (orderCol: string | null) => {
    let query = sb.from(table).select("*", { count: "exact" }).range(offset, offset + limit - 1);
    if (q && searchCols.length) {
      query = query.or(searchCols.map((c) => `${c}.ilike.%${q}%`).join(","));
    }
    if (orderCol) query = query.order(orderCol, { ascending: orderCol === "priority" || orderCol === "key" });
    return query;
  };
  const requested =
    typeof req.query.order === "string"
      ? req.query.order
      : TABLE_ORDER[table] ?? (_noUpdatedAtTables.has(table) ? "created_at" : "updated_at");
  let { data, error, count } = await run(requested);
  if (error && /column|does not exist|42703/i.test(error.message)) {
    if (requested === "updated_at") _noUpdatedAtTables.add(table);
    const fallbackOrder = requested === "updated_at" ? "created_at" : null;
    const retry = await run(fallbackOrder);
    if (retry.error && fallbackOrder !== null && /column|does not exist|42703/i.test(retry.error.message)) {
      const retry2 = await run(null);
      data = retry2.data;
      error = retry2.error;
      count = retry2.count;
    } else {
      data = retry.data;
      error = retry.error;
      count = retry.count;
    }
  }
  if (error) {
    const { tableMissing, memTableList, filterMemLeads } = await import("../lib/memory.js");
    if (tableMissing(error)) {
      if (table === "leads") {
        const bucket = typeof req.query.bucket === "string" ? req.query.bucket : "all";
        const rows = filterMemLeads(bucket);
        return ok(res, { rows, leads: rows, count: rows.length, limit, offset, seeded: true });
      }
      const rows = memTableList(table);
      return ok(res, { rows, count: rows.length, limit, offset, seeded: true });
    }
    return fail(res, 400, error.message);
  }
  const rows = Array.isArray(data) ? data : data ? [data] : [];
  return ok(res, { rows, count: count ?? rows.length, limit, offset });
}

adminRouter.get(
  "/customers",
  asyncHandler(async (req, res) => {
    return listTable(res, req.userClient!, "customers", req, ["name", "email", "phone", "support_code"]);
  }),
);

adminRouter.get(
  "/vendors",
  asyncHandler(async (req, res) => {
    return listTable(res, req.userClient!, "vendors", req, ["business_name", "owner_name", "whatsapp", "email"]);
  }),
);

adminRouter.get(
  "/staff",
  asyncHandler(async (req, res) => {
    const sb = req.userClient!;
    const [{ data: roles, error: rErr }, { data: profiles, error: pErr }] = await Promise.all([
      sb.from("user_roles").select("*").order("created_at", { ascending: false }),
      sb.from("staff_profiles").select("*").order("created_at", { ascending: false }),
    ]);
    if (rErr || pErr) {
      const { tableMissing } = await import("../lib/memory.js");
      if (tableMissing(rErr) || tableMissing(pErr)) {
        return ok(res, { roles: [{ role: "super_admin", email: "admin@karoonline.local" }], profiles: [], seeded: true });
      }
      if (rErr) return fail(res, 400, rErr.message);
      if (pErr) return fail(res, 400, pErr.message);
    }
    return ok(res, { roles: roles ?? [], profiles: profiles ?? [], staff: profiles ?? [] });
  }),
);

adminRouter.post(
  "/staff/grant",
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        phone: z.string().min(10).max(16),
        name: z.string().max(120).optional(),
        zone: z.string().max(120).optional(),
        role_label: z.string().max(80).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const result = await grantStaff({
      phone: parsed.data.phone,
      name: parsed.data.name,
      zone: parsed.data.zone,
      roleLabel: parsed.data.role_label,
      approvedBy: req.userId,
    });
    if (!result.ok) return fail(res, 404, result.error);
    return ok(res, result, 201);
  }),
);

adminRouter.post(
  "/staff/tasks",
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        staff_id: z.string().uuid(),
        title: z.string().min(2).max(160),
        task_type: z.enum(["onboard", "kyc", "standee", "call", "survey", "custom", "category", "care", "review"]),
        amount_inr: z.number().min(0).max(100000).optional(),
        note: z.string().max(500).optional(),
        due_label: z.string().max(40).optional(),
        shop_name: z.string().max(160).optional(),
        target_count: z.number().int().min(0).max(500).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const defaults: Record<string, number> = { onboard: 200, kyc: 50, standee: 50, category: 2, care: 10, review: 2 };
    const task = await assignTask({
      staffId: parsed.data.staff_id,
      title: parsed.data.title,
      taskType: parsed.data.task_type,
      amountInr: parsed.data.amount_inr ?? defaults[parsed.data.task_type] ?? 0,
      note: parsed.data.note,
      dueLabel: parsed.data.due_label,
      shopName: parsed.data.shop_name,
      assignedBy: req.userId,
      targetCount: parsed.data.target_count,
    });
    return ok(res, { task }, 201);
  }),
);

adminRouter.post(
  "/staff/qr-stock",
  asyncHandler(async (req, res) => {
    const parsed = z.object({ staff_id: z.string().uuid(), count: z.number().int().min(1).max(40) }).safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const codes = await issueQrStock(parsed.data.staff_id, parsed.data.count);
    return ok(res, { codes }, 201);
  }),
);

adminRouter.get(
  "/staff/qr-requests",
  asyncHandler(async (_req, res) => ok(res, { items: await listQrRequests() })),
);

adminRouter.get(
  "/staff/desk",
  asyncHandler(async (_req, res) => ok(res, { items: await listPendingDesk() })),
);

adminRouter.post(
  "/staff/desk/:id/approve",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid item");
    const result = await approveDeskItem(id.data);
    if (!result.ok) return fail(res, 400, result.error);
    return ok(res, result);
  }),
);

adminRouter.post(
  "/staff/tickets",
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        staff_id: z.string().uuid(),
        title: z.string().min(2).max(160),
        body: z.string().max(500).optional(),
        contact_phone: z.string().max(20).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const ticket = await createStaffTicket({
      staffId: parsed.data.staff_id,
      title: parsed.data.title,
      body: parsed.data.body,
      contactPhone: parsed.data.contact_phone,
    });
    return ok(res, { ticket }, 201);
  }),
);

adminRouter.post(
  "/staff/tasks/:id/review",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const body = z.object({ approved: z.boolean() }).safeParse(req.body);
    if (!id.success || !body.success) return fail(res, 400, "Invalid task review");
    const result = await reviewTask(id.data, body.data.approved);
    if (!result.ok) return fail(res, 404, result.error);
    return ok(res, result);
  }),
);

adminRouter.get(
  "/staff/withdrawals",
  asyncHandler(async (_req, res) => {
    return ok(res, { withdrawals: await listStaffWithdrawals() });
  }),
);

adminRouter.post(
  "/staff/withdrawals/:id/:action",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const action = z.enum(["paid", "rejected"]).safeParse(req.params.action);
    if (!id.success || !action.success) return fail(res, 400, "Invalid withdrawal action");
    const result = await decideWithdrawal(id.data, action.data, req.userId);
    if (!result.ok) return fail(res, 400, result.error);
    return ok(res, result);
  }),
);

adminRouter.get(
  "/leads",
  asyncHandler(async (req, res) => {
    const bucket = typeof req.query.bucket === "string" ? req.query.bucket : "all";
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 200));
    const q = typeof req.query.q === "string" ? req.query.q.trim() : "";
    const params: unknown[] = [];
    const where: string[] = [];
    if (bucket === "open") {
      where.push(`l.status in ('placed', 'searching', 'open') and coalesce(l.is_marketplace, false) = false`);
    } else if (bucket === "marketplace") {
      where.push(`coalesce(l.is_marketplace, false) = true and l.status <> 'fulfilled'`);
    } else if (bucket === "fulfilled") {
      where.push(`l.status in ('fulfilled', 'completed', 'done')`);
    } else if (bucket === "zero") {
      where.push(`coalesce(n.total_notifs, 0) = 0 and l.status not in ('fulfilled', 'completed', 'cancelled')`);
    }
    if (q) {
      params.push(`%${q}%`);
      const p = `$${params.length}`;
      where.push(`(l.customer_name ilike ${p} or l.customer_phone ilike ${p} or l.sub_category_name ilike ${p} or l.status ilike ${p})`);
    }
    params.push(limit);
    const limitParam = `$${params.length}`;
    const sql = `
      select l.*,
             coalesce(n.total_notifs, 0)::int as notifications,
             coalesce(n.pending_count, 0)::int as pending_count,
             coalesce(n.rejected_count, 0)::int as rejected_count
        from public.leads l
        left join (
          select lead_id,
                 count(*) as total_notifs,
                 count(*) filter (where status in ('sent', 'pending', 'notified')) as pending_count,
                 count(*) filter (where status in ('rejected', 'declined', 'skipped')) as rejected_count
            from public.lead_notifications
           group by lead_id
        ) n on n.lead_id = l.id
       ${where.length ? `where ${where.join(" and ")}` : ""}
       order by l.created_at desc
       limit ${limitParam}`;
    const { rows } = await getPool().query(sql, params);
    return ok(res, { leads: rows, rows, count: rows.length, bucket, source: "postgres" });
  }),
);

adminRouter.post(
  "/leads",
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        action: z.enum(["rebroadcast", "marketplace", "fulfill"]),
        lead_id: z.string().uuid(),
        reason: z.string().max(160).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const { action, lead_id, reason } = parsed.data;
    const pool = getPool();
    if (action === "rebroadcast") {
      const { rows } = await pool.query(
        `update public.leads
            set status = 'placed',
                is_marketplace = false,
                marketplace_reason = null,
                updated_at = now()
          where id = $1
          returning *`,
        [lead_id],
      );
      if (!rows[0]) return fail(res, 404, "Lead not found");
      await pool
        .query(`update public.lead_notifications set status = 'pending', updated_at = now() where lead_id = $1 and status = 'rejected'`, [lead_id])
        .catch(() => {});
      await logLeadActivity(lead_id, "rebroadcast", "Admin sent the request to vendors again", {}, { id: req.userId, role: "admin" });
      return ok(res, { action, lead_id, lead: rows[0] });
    }
    if (action === "marketplace") {
      const { rows } = await pool.query(
        `update public.leads
            set is_marketplace = true,
                marketplace_reason = $2,
                marketplace_at = now(),
                updated_at = now()
          where id = $1
          returning *`,
        [lead_id, reason ?? "admin"],
      );
      if (!rows[0]) return fail(res, 404, "Lead not found");
      await logLeadActivity(lead_id, "marketplace", "Admin moved the request to the marketplace", { reason: reason ?? "admin" }, { id: req.userId, role: "admin" });
      return ok(res, { action, lead_id, lead: rows[0] });
    }
    const { rows } = await pool.query(
      `update public.leads set status = 'fulfilled', is_marketplace = false, updated_at = now() where id = $1 returning *`,
      [lead_id],
    );
    if (!rows[0]) return fail(res, 404, "Lead not found");
    await logLeadActivity(lead_id, "fulfilled", "Admin marked the request fulfilled", {}, { id: req.userId, role: "admin" });
    return ok(res, { action, lead_id, lead: rows[0] });
  }),
);

adminRouter.get(
  "/leads/:id/activity",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid lead id");
    return ok(res, { activity: await leadActivity(id.data) });
  }),
);

adminRouter.get(
  "/catalog/categories",
  asyncHandler(async (req, res) => {
    return listTable(res, req.userClient!, "categories", req, ["name", "slug"]);
  }),
);

adminRouter.get(
  "/catalog/items",
  asyncHandler(async (req, res) => {
    return listTable(res, req.userClient!, "catalog_items", req, ["name", "slug"]);
  }),
);

adminRouter.post(
  "/lookup",
  asyncHandler(async (req, res) => {
    const parsed = LookupSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    return ok(res, await lookupUser(req.userClient!, parsed.data.q));
  }),
);

adminRouter.get(
  "/users/:userId",
  asyncHandler(async (req, res) => {
    const parsed = z.string().uuid().safeParse(req.params.userId);
    if (!parsed.success) return fail(res, 400, "Invalid user id");
    return ok(res, await getUserFull(req.userClient!, parsed.data));
  }),
);

adminRouter.patch(
  "/users/:userId/customer",
  asyncHandler(async (req, res) => {
    const uid = z.string().uuid().safeParse(req.params.userId);
    if (!uid.success) return fail(res, 400, "Invalid user id");
    const parsed = customerPatchSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    return ok(res, await updateCustomerProfile(req.userClient!, uid.data, parsed.data));
  }),
);

adminRouter.patch(
  "/users/:userId/vendor",
  asyncHandler(async (req, res) => {
    const uid = z.string().uuid().safeParse(req.params.userId);
    if (!uid.success) return fail(res, 400, "Invalid user id");
    const parsed = vendorPatchSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    return ok(res, await updateVendorProfile(req.userClient!, uid.data, parsed.data));
  }),
);

adminRouter.post(
  "/users/:userId/wallet",
  asyncHandler(async (req, res) => {
    const uid = z.string().uuid().safeParse(req.params.userId);
    if (!uid.success) return fail(res, 400, "Invalid user id");
    const parsed = WalletSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    return ok(res, await adjustWallet(req.userClient!, uid.data, parsed.data));
  }),
);

adminRouter.post(
  "/users/:userId/block",
  asyncHandler(async (req, res) => {
    const uid = z.string().uuid().safeParse(req.params.userId);
    if (!uid.success) return fail(res, 400, "Invalid user id");
    const parsed = BlockSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    return ok(res, await setUserBlock(req.userClient!, uid.data, parsed.data.blocked));
  }),
);

adminRouter.post(
  "/vendors/:userId/approval",
  asyncHandler(async (req, res) => {
    const uid = z.string().uuid().safeParse(req.params.userId);
    if (!uid.success) return fail(res, 400, "Invalid user id");
    const parsed = ApprovalSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    return ok(res, await setVendorApproval(req.userClient!, uid.data, parsed.data.approved));
  }),
);

const VendorCoinsSchema = z.object({
  coins: z
    .number()
    .int()
    .min(-100000)
    .max(100000)
    .refine((n) => n !== 0, "coins must be non-zero"),
  note: z.string().trim().max(200).optional(),
});

/** Grant (positive) or deduct (negative) LeadX coins on a vendor wallet — admin/testing helper. */
adminRouter.post(
  "/vendors/:userId/coins",
  asyncHandler(async (req, res) => {
    const uid = z.string().uuid().safeParse(req.params.userId);
    if (!uid.success) return fail(res, 400, "Invalid user id");
    const parsed = VendorCoinsSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const { coins, note } = parsed.data;
    const vendorId = uid.data;

    const { rows: vendorRows } = await getPool().query(
      `select user_id, business_name from public.vendors where user_id = $1`,
      [vendorId],
    );
    const vendor = vendorRows[0];
    if (!vendor) return fail(res, 404, "Vendor not found");

    const direction = coins > 0 ? "credit" : "debit";
    const client = await getPool().connect();
    try {
      await client.query("begin");
      await client.query(`insert into public.vendor_wallets (vendor_id) values ($1) on conflict (vendor_id) do nothing`, [vendorId]);
      const w = await client.query(
        `update public.vendor_wallets
            set leadx_coins = greatest(0, coalesce(leadx_coins, 0) + $2),
                updated_at = now()
          where vendor_id = $1
          returning leadx_coins`,
        [vendorId, coins],
      );
      await client.query(
        `insert into public.wallet_transactions (vendor_id, user_id, amount_inr, kind, purpose, direction, coins, description, wallet_kind, status)
         values ($1, $1, 0, $2, 'admin_adjustment', $2, $3, $4, 'leadx', 'success')`,
        [vendorId, direction, Math.abs(coins), note || "Admin adjustment"],
      );
      await client.query("commit");
      return ok(res, {
        vendor_id: vendorId,
        business_name: vendor.business_name ?? null,
        coins_left: Number(w.rows[0]?.leadx_coins ?? 0),
      });
    } catch (e) {
      await client.query("rollback").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }),
);

adminRouter.post(
  "/kyc/:id/status",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid kyc id");
    const parsed = KycStatusSchema.safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    return ok(res, await setKycStatus(req.userClient!, id.data, parsed.data.status, parsed.data.notes));
  }),
);

adminRouter.get(
  "/table/:table",
  asyncHandler(async (req, res) => {
    const table = String(req.params.table);
    if (!isAllowedTable(table)) return fail(res, 400, `Table not allowed. Allowed: ${ADMIN_CRUD_TABLES.join(", ")}`);
    if (table === "sms_gateways") await seedSmsGateways();
    return listTable(res, tryServiceRole() ?? req.userClient!, table, req);
  }),
);

adminRouter.post(
  "/table/:table",
  asyncHandler(async (req, res) => {
    const table = String(req.params.table);
    if (!isAllowedTable(table)) return fail(res, 400, "Table not allowed");
    const row = req.body && typeof req.body === "object" ? req.body : {};
    const sb = tryServiceRole() ?? req.userClient!;
    if (table === "app_settings" && typeof (row as { key?: string }).key === "string") {
      const { data, error } = await sb
        .from(table)
        .upsert(
          { ...row, updated_at: new Date().toISOString() },
          { onConflict: "key" },
        )
        .select("*")
        .single();
      if (error) return fail(res, 400, error.message);
      return ok(res, { row: data });
    }
    const { data, error } = await sb.from(table).insert(row).select("*").single();
    if (error) {
      const { tableMissing, memTableInsert, memTableUpdate } = await import("../lib/memory.js");
      if (tableMissing(error)) {
        const body = row as Record<string, unknown>;
        const saved = body.id ? memTableUpdate(table, String(body.id), body) : memTableInsert(table, body);
        return ok(res, { row: saved, seeded: true });
      }
      return fail(res, 400, error.message);
    }
    return ok(res, { row: data });
  }),
);

adminRouter.patch(
  "/table/:table",
  asyncHandler(async (req, res) => {
    const table = String(req.params.table);
    if (!isAllowedTable(table)) return fail(res, 400, "Table not allowed");
    const body = (req.body ?? {}) as Record<string, unknown>;
    const id = (typeof req.query.id === "string" ? req.query.id : body.id) as string | undefined;
    if (!id) return fail(res, 400, "id required");
    const { id: _id, ...patch } = body;
    const withTs = _noUpdatedAtTables.has(table)
      ? patch
      : { ...patch, updated_at: new Date().toISOString() };
    let { data, error } = await req.userClient!
      .from(table)
      .update(withTs)
      .eq("id", id)
      .select("*")
      .maybeSingle();
    if (error && /column\s+"updated_at".*does not exist/i.test(error.message)) {
      _noUpdatedAtTables.add(table);
      const retry = await req.userClient!
        .from(table)
        .update(patch)
        .eq("id", id)
        .select("*")
        .maybeSingle();
      data = retry.data;
      error = retry.error;
    }
    if (error) return fail(res, 400, error.message);
    return ok(res, { row: data });
  }),
);

adminRouter.delete(
  "/table/:table",
  asyncHandler(async (req, res) => {
    const table = String(req.params.table);
    if (!isAllowedTable(table)) return fail(res, 400, "Table not allowed");
    const id = (typeof req.query.id === "string" ? req.query.id : (req.body as { id?: string })?.id) ?? "";
    if (!id) return fail(res, 400, "id required");
    const { error } = await req.userClient!.from(table).delete().eq("id", id);
    if (error) {
      const { tableMissing, memTableDelete } = await import("../lib/memory.js");
      if (tableMissing(error)) return ok(res, { deleted: memTableDelete(table, id), seeded: true });
      return fail(res, 400, error.message);
    }
    return ok(res, { deleted: id });
  }),
);

adminRouter.get(
  "/wallet-requests",
  asyncHandler(async (req, res) => {
    const status = z.enum(["pending", "success", "failed", "all"]).catch("pending").parse(req.query.status);
    const { rows } = await getPool().query(
      `select t.*, v.business_name, v.owner_name, v.whatsapp
         from public.wallet_transactions t left join public.vendors v on v.user_id = t.vendor_id
        where t.kind = 'credit' and ($1 = 'all' or t.status = $1)
        order by t.created_at desc limit 300`,
      [status],
    );
    return ok(res, { requests: rows });
  }),
);

adminRouter.post(
  "/wallet-requests/:id/:action",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const action = z.enum(["approve", "reject"]).safeParse(req.params.action);
    if (!id.success || !action.success) return fail(res, 400, "Invalid request");
    const note = z.string().max(300).optional().catch(undefined).parse(req.body?.note);
    if (action.data === "approve") {
      const r = await settle({ id: id.data }, null, { approved_by: req.userId, note: note ?? null });
      return r.ok ? ok(res, r) : fail(res, 400, r.error);
    }
    const { rows } = await getPool().query(
      `update public.wallet_transactions
          set status = 'failed', metadata = coalesce(metadata, '{}'::jsonb) || $2::jsonb
        where id = $1 and kind = 'credit' and status = 'pending' returning id`,
      [id.data, JSON.stringify({ rejected_by: req.userId, note: note ?? null })],
    );
    if (!rows[0]) return fail(res, 409, "Request is not pending");
    return ok(res, { rejected: id.data });
  }),
);

adminRouter.post(
  "/broadcast/send",
  asyncHandler(async (req, res) => {
    const parsed = z
      .object({
        title: z.string().trim().min(2).max(120),
        message: z.string().trim().min(2).max(500),
        audience: z.enum(["customers", "vendors", "staff"]),
      })
      .safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const result = await sendBroadcast({ ...parsed.data, actorId: req.userId });
    if (!result.ok) return fail(res, 400, result.error);
    return ok(res, result);
  }),
);

adminRouter.get(
  "/finance/summary",
  asyncHandler(async (_req, res) => ok(res, await financeSummary())),
);

adminRouter.get(
  "/refunds",
  asyncHandler(async (_req, res) => ok(res, { refunds: await listRefunds() })),
);

adminRouter.post(
  "/refunds/:id",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    const parsed = z.object({ action: z.enum(["approve", "reject"]), reason: z.string().trim().max(300).optional() }).safeParse(req.body);
    if (!id.success || !parsed.success) return fail(res, 400, "Invalid refund");
    const result = await decideRefund(id.data, parsed.data.action, parsed.data.reason ?? "", req.userId);
    return result.ok ? ok(res, result) : fail(res, 409, result.error);
  }),
);

adminRouter.post(
  "/offers/:id/reject",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid offer");
    const result = await rejectOffer(id.data, req.userId);
    return result.ok ? ok(res, result) : fail(res, 404, result.error);
  }),
);

adminRouter.post(
  "/staff/desk/:id/reject",
  asyncHandler(async (req, res) => {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) return fail(res, 400, "Invalid item");
    const result = await rejectDeskItem(id.data);
    return result.ok ? ok(res, result) : fail(res, 409, result.error);
  }),
);

adminRouter.post(
  "/gateways/check",
  asyncHandler(async (req, res) => {
    const parsed = z.object({ table: z.string().min(1).max(80), id: z.string().uuid() }).safeParse(req.body);
    if (!parsed.success) return zodFail(res, parsed.error);
    const result = await checkGateway(parsed.data.table, parsed.data.id);
    return result.ok ? ok(res, result) : fail(res, 400, result.error);
  }),
);
