import { getPool } from "./pg-client.js";
import { pushToUser } from "./push.js";

const SEND_CAP = 150;

async function columnSet(table: string) {
  const { rows } = await getPool().query(
    `select column_name from information_schema.columns where table_schema = 'public' and table_name = $1`,
    [table],
  );
  return new Set(rows.map((row) => String(row.column_name)));
}

export async function sendBroadcast(input: {
  title: string;
  message: string;
  audience: "customers" | "vendors" | "staff";
  actorId?: string;
}) {
  const pool = getPool();
  const table = input.audience === "customers" ? "customers" : input.audience === "vendors" ? "vendors" : "staff_profiles";
  const cols = await columnSet(table);
  if (!cols.has("user_id")) {
    return { ok: false as const, error: "Is audience par user_id column nahi hai" };
  }
  const { rows: people } = await pool.query(
    `select distinct user_id from public.${table} where user_id is not null limit $1`,
    [SEND_CAP],
  );
  const userIds = people.map((row) => String(row.user_id));

  const campaignCols = await columnSet("notification_campaigns");
  const record: Record<string, unknown> = {};
  if (campaignCols.has("title")) record.title = input.title;
  if (campaignCols.has("name")) record.name = input.title;
  if (campaignCols.has("message")) record.message = input.message;
  if (campaignCols.has("body")) record.body = input.message;
  if (campaignCols.has("audience")) record.audience = input.audience;
  if (campaignCols.has("status")) record.status = "sending";
  if (campaignCols.has("is_active")) record.is_active = true;
  const keys = Object.keys(record);
  let campaignId: string | null = null;
  if (keys.length) {
    const params = keys.map((key) => record[key]);
    const inserted = await pool.query(
      `insert into public.notification_campaigns (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning id`,
      params,
    );
    campaignId = inserted.rows[0]?.id ? String(inserted.rows[0].id) : null;
  }

  let sent = 0;
  let failed = 0;
  let reason: string | null = null;
  for (const userId of userIds) {
    const result = await pushToUser({
      userId,
      title: input.title,
      body: input.message,
      channel: "default",
      tag: campaignId ? `campaign-${campaignId}` : "admin-broadcast",
      extraData: { kind: "broadcast" },
    });
    if (result.ok) sent += result.sent ?? 1;
    else {
      failed += 1;
      if (!reason && "reason" in result && result.reason) reason = String(result.reason);
    }
  }

  if (campaignId && campaignCols.has("status")) {
    await pool.query(`update public.notification_campaigns set status = $2 where id = $1`, [
      campaignId,
      sent > 0 ? "sent" : "failed",
    ]);
  }

  return {
    ok: true as const,
    campaignId,
    targeted: userIds.length,
    sent,
    failed,
    reason,
    capped: userIds.length >= SEND_CAP,
    actorId: input.actorId ?? null,
  };
}

export async function financeSummary() {
  const pool = getPool();
  const orders = await pool.query(
    `select count(*)::int as orders, coalesce(sum(total_inr), 0)::float as gmv
       from public.shop_orders
      where created_at >= date_trunc('month', now())`,
  ).catch(() => ({ rows: [{ orders: 0, gmv: 0 }] }));
  const pending = await pool.query(
    `select count(*)::int as count, coalesce(sum(amount_inr), 0)::float as amount
       from public.wallet_transactions
      where kind = 'credit' and status = 'pending'`,
  ).catch(() => ({ rows: [{ count: 0, amount: 0 }] }));
  const refunds = await pool.query(
    `select count(*)::int as count
       from public.shop_orders
      where status in ('refund', 'refund_requested', 'return', 'returned')`,
  ).catch(() => ({ rows: [{ count: 0 }] }));
  return {
    monthOrders: Number(orders.rows[0]?.orders ?? 0),
    monthGmv: Number(orders.rows[0]?.gmv ?? 0),
    pendingPayouts: Number(pending.rows[0]?.count ?? 0),
    pendingPayoutInr: Number(pending.rows[0]?.amount ?? 0),
    openRefunds: Number(refunds.rows[0]?.count ?? 0),
  };
}

export async function listRefunds() {
  const { rows } = await getPool().query(
    `select id, code, status, total_inr, visitor_name, vendor_id, customer_id, user_id, created_at
       from public.shop_orders
      where status in ('refund', 'refund_requested', 'return', 'returned')
      order by created_at desc
      limit 100`,
  ).catch(() => ({ rows: [] as Record<string, unknown>[] }));
  return rows.map((row) => ({
    id: row.id,
    code: row.code,
    status: row.status,
    amount: row.total_inr,
    name: row.visitor_name,
    vendorId: row.vendor_id,
    customerId: row.customer_id ?? row.user_id,
    createdAt: row.created_at,
  }));
}

export async function decideRefund(id: string, action: "approve" | "reject", reason: string, actorId?: string) {
  const next = action === "approve" ? "refunded" : "delivered";
  const note = reason.slice(0, 300);
  const { rows } = await getPool().query(
    `update public.shop_orders
        set status = $2, note = $3, updated_at = now()
      where id = $1
        and status in ('refund', 'refund_requested', 'return', 'returned')
      returning id, status, total_inr`,
    [id, next, note],
  ).catch(() =>
    getPool().query(
      `update public.shop_orders
          set status = $2
        where id = $1
          and status in ('refund', 'refund_requested', 'return', 'returned')
        returning id, status, total_inr`,
      [id, next],
    ),
  );
  if (!rows[0]) return { ok: false as const, error: "Yeh refund pending nahi hai" };
  return { ok: true as const, id: rows[0].id, status: rows[0].status, amount: rows[0].total_inr, actorId: actorId ?? null };
}

export async function rejectOffer(id: string, actorId?: string) {
  const pool = getPool();
  const cols = await columnSet("web_offers");
  if (!cols.has("id")) return { ok: false as const, error: "Offers table nahi mili" };
  const sets = ["updated_at = now()"];
  if (cols.has("status")) sets.push(`status = 'rejected'`);
  if (cols.has("is_active")) sets.push(`is_active = false`);
  const { rows } = await pool.query(
    `update public.web_offers set ${sets.join(", ")} where id = $1 returning *`,
    [id],
  );
  const offer = rows[0] as Record<string, unknown> | undefined;
  if (!offer) return { ok: false as const, error: "Offer nahi mili" };

  const vendorId = String(offer.vendor_id ?? offer.user_id ?? "");
  const amount = Number(offer.price_inr ?? offer.amount_inr ?? offer.budget_inr ?? 0);
  let credited = 0;
  if (vendorId && Number.isFinite(amount) && amount > 0) {
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query(`insert into public.vendor_wallets (vendor_id) values ($1) on conflict (vendor_id) do nothing`, [vendorId]);
      await client.query(
        `update public.vendor_wallets set balance_inr = coalesce(balance_inr, 0) + $2, updated_at = now() where vendor_id = $1`,
        [vendorId, amount],
      );
      await client.query(
        `insert into public.wallet_transactions (vendor_id, user_id, amount_inr, kind, purpose, direction, description, wallet_kind, status)
         values ($1, $1, $2, 'credit', 'ad_refund', 'credit', $3, 'inr', 'success')`,
        [vendorId, amount, "Ad reject — paisa wallet me wapas"],
      );
      await client.query("commit");
      credited = amount;
    } catch {
      await client.query("rollback").catch(() => undefined);
    } finally {
      client.release();
    }
  }
  return { ok: true as const, id, credited, actorId: actorId ?? null };
}

export async function rejectDeskItem(id: string) {
  const { rows } = await getPool().query(
    `update public.staff_desk_items set status = 'rejected' where id = $1 and status = 'pending' returning id`,
    [id],
  );
  if (!rows[0]) return { ok: false as const, error: "Item pending nahi hai" };
  return { ok: true as const };
}

const GATEWAY_TABLES = new Set([
  "sms_gateways",
  "whatsapp_providers",
  "payment_gateways",
  "cashfree_services",
  "maps_services",
  "firebase_services",
  "kyc_providers",
  "logistics_gateways",
  "voice_providers",
]);

function hasSecretValue(obj: unknown): boolean {
  if (!obj || typeof obj !== "object") return false;
  for (const [key, val] of Object.entries(obj as Record<string, unknown>)) {
    if (/key|secret|token|password|json|account|cred/i.test(key)) {
      if (typeof val === "string" && val.trim().length > 0) return true;
      if (val && typeof val === "object" && Object.keys(val as Record<string, unknown>).length > 0) return true;
    }
    if (key === "config" && val && typeof val === "object" && hasSecretValue(val)) {
      return true;
    }
  }
  return false;
}

export async function checkGateway(table: string, id: string) {
  if (!GATEWAY_TABLES.has(table)) return { ok: false as const, error: "Table allowed nahi" };
  const { rows } = await getPool().query(`select * from public.${table} where id = $1 limit 1`, [id]);
  const row = rows[0] as Record<string, unknown> | undefined;
  if (!row) return { ok: false as const, error: "Row nahi mili" };
  const hasKey = hasSecretValue(row);
  return {
    ok: true as const,
    hasKey,
    active: row.is_active === true || row.status === "active" || row.status === "live",
  };
}
