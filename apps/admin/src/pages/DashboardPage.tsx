import { useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { apiFetch, asList, asRecord, bool, num, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { Bars, Chip, Chips, Kpi, KpiGrid, Panel, inr, when } from "@/components/admin/console-ui";

type Row = Record<string, unknown>;
type RangeId = "aaj" | "d7" | "d30";
type StatsBucket = { total: number; week: number; month: number; blocked: number };
type Stats = {
  customers: StatsBucket;
  vendors: StatsBucket;
  staff: StatsBucket;
  categories: number;
  activeGateways: number;
  activeLogistics: number;
  coinRate: number;
  leads: number;
};
type ListResult = { rows: Row[]; total: number };
type Bag = { rows: Row[]; error: boolean };
type Todos = {
  wallet: Bag;
  staff: Bag;
  offers: Bag;
  banners: Bag;
  campaigns: Bag;
  feedback: Bag;
};
type Act = { key: string; at: number; seq: number; icon: string; time: string; to: string; body: ReactNode };

const RANGES: { id: RangeId; label: string }[] = [
  { id: "aaj", label: "Aaj" },
  { id: "d7", label: "7 din" },
  { id: "d30", label: "30 din" },
];
const WEEK = ["Ravi", "Som", "Mangal", "Budh", "Guru", "Shukr", "Shani"];
const AREA_FIELDS = ["area", "locality", "zone", "city"] as const;
const ORDER_AMOUNT = ["amount", "total", "total_inr", "grand_total"] as const;
const SPLITS: { label: string; keys: string[]; color: string }[] = [
  { label: "Commission", keys: ["commission", "commission_inr", "platform_fee", "platform_fee_inr"], color: "#EE6A0D" },
  { label: "Ads", keys: ["ad_amount", "ads_inr", "ad_inr", "banner_inr"], color: "#1D4ED8" },
  { label: "Subscription", keys: ["subscription", "subscription_inr", "plan_amount", "rent_inr"], color: "#16A34A" },
];

function bucket(v: unknown): StatsBucket {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  return {
    total: num(o.total),
    week: num(o.week),
    month: num(o.month),
    blocked: num(o.blocked),
  };
}

function fmt(n: number) {
  return n.toLocaleString("en-IN");
}

function kpiValue(loading: boolean, error: boolean, n: number | null) {
  if (loading) return "…";
  if (error || n == null) return "—";
  return fmt(n);
}

function norm(v: unknown) {
  return str(v).trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function rangeStart(range: RangeId) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  if (range === "d7") d.setDate(d.getDate() - 6);
  if (range === "d30") d.setDate(d.getDate() - 29);
  return d.getTime();
}

function inRange(v: unknown, start: number) {
  const t = Date.parse(str(v));
  return Number.isFinite(t) && t >= start;
}

function hasCreated(rows: Row[]) {
  return rows.some((r) => r.created_at != null && str(r.created_at) !== "");
}

function orderAmount(row: Row): number | null {
  for (const key of ORDER_AMOUNT) {
    if (row[key] == null || row[key] === "") continue;
    const n = Number(row[key]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function hasAmount(rows: Row[]) {
  return rows.some((r) => orderAmount(r) != null);
}

function maskPhone(raw: string) {
  const digits = raw.replace(/\D/g, "");
  const n = digits.length > 10 && digits.startsWith("91") ? digits.slice(-10) : digits;
  if (n.length < 6) return "xxx";
  return `${n.slice(0, 2)}xxx${n.slice(-4)}`;
}

function looksPhone(value: string) {
  const compact = value.replace(/[\s-]/g, "");
  const digits = compact.replace(/\D/g, "");
  return digits.length >= 8 && digits.length >= compact.length - 1;
}

function safeName(value: string) {
  const text = value.trim();
  if (!text) return "";
  return looksPhone(text) ? maskPhone(text) : text;
}

function areaOf(row: Row) {
  for (const key of AREA_FIELDS) {
    const value = str(row[key]).trim();
    if (value) return value;
  }
  return "";
}

function idOf(v: unknown) {
  return typeof v === "string" || typeof v === "number" ? String(v) : "";
}

function indexById(rows: Row[]) {
  const map = new Map<string, Row>();
  for (const row of rows) {
    const userId = idOf(row.user_id);
    const id = idOf(row.id);
    if (userId) map.set(userId, row);
    if (id) map.set(id, row);
  }
  return map;
}

function customerLabel(row: Row) {
  const name = safeName(str(row.visitor_name || row.customer_name || row.name));
  if (name) return name;
  const phone = str(row.visitor_phone || row.customer_phone || row.phone || row.whatsapp).trim();
  if (phone) return maskPhone(phone);
  return "—";
}

function vendorLabel(row: Row, map: Map<string, Row>) {
  const named = safeName(str(row.vendor_name || row.business_name || row.shop_name || row.owner_name));
  if (named) return named;
  const id = idOf(row.vendor_id) || idOf(row.user_id) || idOf(row.accepted_vendor_id);
  const hit = id ? map.get(id) : undefined;
  if (!hit) return "—";
  return safeName(str(hit.business_name || hit.owner_name || hit.name)) || "—";
}

async function loadList(path: string): Promise<ListResult> {
  const raw = await apiFetch(path);
  const rows = asList(raw);
  const count = asRecord(raw).count;
  return { rows, total: count == null ? rows.length : num(count, rows.length) };
}

async function bag(path: string): Promise<Bag> {
  try {
    return { rows: asList(await apiFetch(path)), error: false };
  } catch {
    return { rows: [], error: true };
  }
}

async function loadWallet(): Promise<Bag> {
  try {
    const raw = await apiFetch("/v1/admin/wallet-requests?status=pending");
    const rec = asRecord(raw);
    const rows = Array.isArray(rec.requests) ? (rec.requests as Row[]) : asList(raw);
    return { rows, error: false };
  } catch {
    return { rows: [], error: true };
  }
}

async function loadTodos(): Promise<Todos> {
  const [wallet, staff, offers, banners, campaigns, feedback] = await Promise.all([
    loadWallet(),
    bag("/v1/admin/staff/withdrawals"),
    bag("/v1/admin/table/web_offers?limit=500"),
    bag("/v1/admin/table/referral_banners?limit=500"),
    bag("/v1/admin/table/qr_campaigns?limit=500"),
    bag("/v1/admin/table/feedback_reports?limit=500"),
  ]);
  return { wallet, staff, offers, banners, campaigns, feedback };
}

function unverifiedCount(rows: Row[]): number | null {
  if (!rows.length) return 0;
  const canTell = rows.some((r) => (r.verified != null && str(r.verified) !== "") || norm(r.status) !== "");
  if (!canTell) return null;
  return rows.filter((r) => {
    if (bool(r.is_blocked) || norm(r.status) === "blocked") return false;
    if (r.verified != null && str(r.verified) !== "") return !bool(r.verified);
    const status = norm(r.status);
    return status === "pending" || status === "unverified" || status === "submitted" || status === "review" || status === "pd";
  }).length;
}

function statusCount(rows: Row[], allow: Set<string>) {
  const tagged = rows.filter((r) => norm(r.status));
  if (!rows.length) return 0;
  if (!tagged.length) return null;
  return tagged.filter((r) => allow.has(norm(r.status))).length;
}

function adsWaiting(parts: Bag[]) {
  const wait = new Set(["pending", "review", "submitted", "in_review", "waiting", "queued"]);
  let n = 0;
  let drafts = 0;
  let known = false;
  let failed = 0;
  let noStatus = 0;
  for (const part of parts) {
    if (part.error) {
      failed += 1;
      continue;
    }
    if (!part.rows.length) {
      known = true;
      continue;
    }
    const count = statusCount(part.rows, wait);
    if (count == null) {
      noStatus += 1;
      continue;
    }
    known = true;
    n += count;
    drafts += part.rows.filter((r) => norm(r.status) === "draft").length;
  }
  if (!known) return { n: null as number | null, note: failed ? "load nahi hua" : "status field nahi mila" };
  const notes = [
    failed ? "kuch list load nahi hui" : "",
    noStatus ? "kuch me status nahi" : "",
    drafts ? `${fmt(drafts)} draft` : "",
  ].filter(Boolean);
  return { n, note: notes.join(" · ") };
}

function feedbackOpen(part: Bag) {
  if (part.error) return { n: null as number | null, note: "load nahi hua" };
  const n = statusCount(part.rows, new Set(["open", "pending", "new", "unresolved"]));
  if (n == null) return { n: null, note: "status field nahi mila" };
  return { n, note: "" };
}

function pendingBag(part: Bag, assumeFiltered: boolean) {
  if (part.error) return { n: null as number | null, problem: "load nahi hua" };
  if (!part.rows.length) return { n: 0, problem: "" };
  const n = statusCount(part.rows, new Set(["pending"]));
  if (n == null) return assumeFiltered ? { n: part.rows.length, problem: "" } : { n: null, problem: "status field nahi mila" };
  return { n, problem: "" };
}

function payoutWaiting(wallet: Bag, staff: Bag) {
  const left = pendingBag(wallet, true);
  const right = pendingBag(staff, false);
  if (left.n == null && right.n == null) {
    return { n: null as number | null, note: [left.problem, right.problem].filter(Boolean).join(" · ") || "load nahi hua" };
  }
  const note = [
    left.n == null ? `wallet: ${left.problem}` : "",
    right.n == null ? `staff: ${right.problem}` : "",
  ].filter(Boolean).join(" · ");
  return { n: (left.n ?? 0) + (right.n ?? 0), note };
}

function weekBars(orders: Row[], start: number, withMoney: boolean) {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  const sums = [0, 0, 0, 0, 0, 0, 0];
  const seen = [0, 0, 0, 0, 0, 0, 0];
  for (const order of orders) {
    if (!inRange(order.created_at, start)) continue;
    const t = Date.parse(str(order.created_at));
    if (!Number.isFinite(t)) continue;
    const day = new Date(t).getDay();
    counts[day] += 1;
    const amount = orderAmount(order);
    if (amount != null) {
      sums[day] += amount;
      seen[day] += 1;
    }
  }
  const today = new Date().getDay();
  return WEEK.map((name, i) => ({
    label: i === today ? "Aaj" : name,
    value: counts[i],
    display: withMoney && seen[i] > 0 ? `${fmt(counts[i])} · ${inr(sums[i])}` : fmt(counts[i]),
  }));
}

function splitBars(orders: Row[]) {
  const found = SPLITS.map((part) => {
    let total = 0;
    let hit = false;
    for (const order of orders) {
      for (const key of part.keys) {
        if (order[key] == null || order[key] === "") continue;
        const n = Number(order[key]);
        if (!Number.isFinite(n)) continue;
        hit = true;
        total += n;
        break;
      }
    }
    return { ...part, total, hit };
  }).filter((part) => part.hit);
  if (!found.length) return null;
  return found.map((part) => ({
    label: part.label,
    value: part.total,
    display: inr(part.total),
    color: part.color,
  }));
}

function buildAreas(vendors: Row[], orders: Row[]) {
  const stats = new Map<string, { v: number; o: number }>();
  const add = (label: string, key: "v" | "o") => {
    const current = stats.get(label) ?? { v: 0, o: 0 };
    current[key] += 1;
    stats.set(label, current);
  };
  let vendorHits = 0;
  for (const row of vendors) {
    const area = areaOf(row);
    if (!area) continue;
    vendorHits += 1;
    add(area, "v");
  }
  const map = indexById(vendors);
  let orderHits = 0;
  for (const row of orders) {
    const id = idOf(row.vendor_id) || idOf(row.user_id);
    const vendor = id ? map.get(id) : undefined;
    const area = areaOf(row) || (vendor ? areaOf(vendor) : "");
    if (!area) continue;
    orderHits += 1;
    add(area, "o");
  }
  if (!stats.size) return { rows: [] as { label: string; value: number; display: string }[], via: "" };
  const via = vendorHits && orderHits ? "vendors · orders" : vendorHits ? "vendors" : "orders";
  const rows = [...stats.entries()]
    .sort((a, b) => b[1].v - a[1].v || b[1].o - a[1].o)
    .slice(0, 8)
    .map(([label, stat]) => ({
      label,
      value: stat.v || stat.o,
      display: vendorHits && orderHits ? `${fmt(stat.v)} · ${fmt(stat.o)}` : fmt(stat.v || stat.o),
    }));
  return { rows, via };
}

function groupCount(rows: Row[]) {
  const map = new Map<string, number>();
  for (const row of rows) {
    const area = areaOf(row);
    if (!area) continue;
    map.set(area, (map.get(area) ?? 0) + 1);
  }
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([label, value]) => ({ label, value }));
}

function capText(label: string, data: ListResult | undefined) {
  if (!data || data.total <= data.rows.length) return "";
  return `${label} ${fmt(data.rows.length)}/${fmt(data.total)}`;
}

function TodoLink({ to, n, label, note }: { to: string; n: string; label: string; note?: string }) {
  return (
    <Link to={to} className="block rounded-[14px] border border-[#E8E9EF] bg-[#FAFAFC] px-3 py-3 text-left">
      <b className="block text-lg">{n}</b>
      <small className="block text-[11.5px] font-bold text-[#7b7a88]">{label}</small>
      {note ? <small className="mt-0.5 block text-[10.5px] font-semibold text-[#9a99a8]">{note}</small> : null}
    </Link>
  );
}

export default function DashboardPage() {
  const [range, setRange] = useState<RangeId>("aaj");
  const start = rangeStart(range);
  const rangeLabel = RANGES.find((item) => item.id === range)?.label ?? "Aaj";

  const statsQ = useQuery({
    queryKey: ["admin-stats"],
    queryFn: async () => {
      const raw = asRecord(await apiFetch("/v1/admin/stats"));
      return {
        customers: bucket(raw.customers),
        vendors: bucket(raw.vendors),
        staff: bucket(raw.staff),
        categories: num(raw.categories ?? raw.catalog),
        activeGateways: num(raw.activeGateways ?? raw.gateways),
        activeLogistics: num(raw.activeLogistics ?? raw.logistics),
        coinRate: num(raw.coinRate ?? raw.coin_rate_inr),
        leads: num(raw.leads),
      } satisfies Stats;
    },
  });
  const ordersQ = useQuery({
    queryKey: ["desk-orders"],
    queryFn: () => loadList("/v1/admin/table/shop_orders?limit=500&order=created_at"),
  });
  const leadsQ = useQuery({
    queryKey: ["desk-leads"],
    queryFn: () => loadList("/v1/admin/leads?limit=500"),
  });
  const vendorsQ = useQuery({
    queryKey: ["desk-vendors"],
    queryFn: () => loadList("/v1/admin/vendors?limit=500"),
  });
  const customersQ = useQuery({
    queryKey: ["desk-customers"],
    queryFn: () => loadList("/v1/admin/customers?limit=500"),
  });
  const visitsQ = useQuery({
    queryKey: ["desk-visits"],
    retry: false,
    queryFn: async () => asList(await apiFetch("/v1/admin/table/shop_visits?limit=500")),
  });
  const todosQ = useQuery({
    queryKey: ["desk-todos"],
    queryFn: loadTodos,
  });

  const s = statsQ.data ?? null;
  const orderRows = ordersQ.data?.rows ?? [];
  const leadRows = leadsQ.data?.rows ?? [];
  const vendorRows = vendorsQ.data?.rows ?? [];
  const customerRows = customersQ.data?.rows ?? [];
  const datedOrders = hasCreated(orderRows);
  const periodOrders = datedOrders ? orderRows.filter((row) => inRange(row.created_at, start)) : orderRows;
  const moneyKnown = ordersQ.isSuccess && hasAmount(orderRows);
  const gmv = useMemo(() => {
    if (!moneyKnown || !datedOrders) return { count: null as number | null, sum: null as number | null, seen: 0 };
    let sum = 0;
    let seen = 0;
    for (const row of periodOrders) {
      const amount = orderAmount(row);
      if (amount == null) continue;
      sum += amount;
      seen += 1;
    }
    return { count: periodOrders.length, sum, seen };
  }, [moneyKnown, datedOrders, periodOrders]);

  const activity = useMemo(() => {
    const map = indexById(vendorRows);
    const items: Act[] = [];
    const anyDated = hasCreated(orderRows) || hasCreated(leadRows) || hasCreated(vendorRows);
    const pushRows = (rows: Row[], kind: "order" | "lead" | "vendor") => {
      const dated = hasCreated(rows);
      if (!dated && anyDated) return;
      const list = dated ? rows.filter((row) => inRange(row.created_at, start)) : rows.slice(0, 4);
      list.forEach((row, seq) => {
        const at = dated ? Date.parse(str(row.created_at)) || 0 : 0;
        if (kind === "order") {
          const shop = vendorLabel(row, map);
          const amount = orderAmount(row);
          items.push({
            key: `order-${idOf(row.id) || idOf(row.code)}-${seq}`,
            at,
            seq,
            icon: "🛒",
            time: dated ? when(row.created_at) : "—",
            to: "/orders",
            body: (
              <>
                <b>{customerLabel(row)}</b>
                {" · order"}
                {shop !== "—" ? ` · ${shop}` : ""}
                {amount != null ? ` · ${inr(amount)}` : ""}
              </>
            ),
          });
        } else if (kind === "lead") {
          const category = str(row.sub_category_name || row.category || row.trade).trim();
          items.push({
            key: `lead-${idOf(row.id)}-${seq}`,
            at,
            seq,
            icon: "⚡",
            time: dated ? when(row.created_at) : "—",
            to: "/orders",
            body: (
              <>
                <b>{customerLabel(row)}</b>
                {" · lead"}
                {category ? ` · ${category}` : ""}
              </>
            ),
          });
        } else {
          const shop = safeName(str(row.business_name || row.owner_name || row.name)) || "Naam nahi";
          items.push({
            key: `vendor-${idOf(row.user_id) || idOf(row.id)}-${seq}`,
            at,
            seq,
            icon: "🏪",
            time: dated ? when(row.created_at) : "—",
            to: "/vendors",
            body: (
              <>
                <b>{shop}</b>
                {dated ? " · naya vendor" : " · vendor"}
              </>
            ),
          });
        }
      });
    };
    if (ordersQ.isSuccess) pushRows(orderRows, "order");
    if (leadsQ.isSuccess) pushRows(leadRows, "lead");
    if (vendorsQ.isSuccess) pushRows(vendorRows, "vendor");
    items.sort((a, b) => b.at - a.at || a.seq - b.seq);
    return items.slice(0, 8);
  }, [orderRows, leadRows, vendorRows, start, ordersQ.isSuccess, leadsQ.isSuccess, vendorsQ.isSuccess]);

  const areas = useMemo(() => buildAreas(vendorRows, periodOrders), [vendorRows, periodOrders]);
  const visitBars = visitsQ.isSuccess ? groupCount(visitsQ.data ?? []) : [];
  const areaView = areas.rows.length
    ? areas
    : visitBars.length
      ? { rows: visitBars, via: "shop visits" }
      : { rows: [], via: "" };
  const moneySplit = ordersQ.isSuccess ? splitBars(datedOrders ? periodOrders : orderRows) : null;
  const week = ordersQ.isSuccess && datedOrders ? weekBars(orderRows, start, moneyKnown) : [];
  const weekTotal = week.reduce((sum, bar) => sum + bar.value, 0);
  const showLiveBars = (ordersQ.isSuccess && !datedOrders) || (ordersQ.isError && !!s);
  const liveNote = ordersQ.isError
    ? "Orders load nahi hue — yeh stats ki ginti hai."
    : "Order par created_at nahi — yeh stats ki ginti hai.";

  const newCustomers = customersQ.isSuccess && hasCreated(customerRows)
    ? customerRows.filter((row) => inRange(row.created_at, start)).length
    : null;
  const newVendors = vendorsQ.isSuccess && hasCreated(vendorRows)
    ? vendorRows.filter((row) => inRange(row.created_at, start)).length
    : null;
  const customerHint = (() => {
    if (newCustomers != null) {
      const tail = customersQ.data && customersQ.data.total > customerRows.length ? " · list adhuri" : "";
      return `+${fmt(newCustomers)} is avadhi me${tail}`;
    }
    if (customersQ.isLoading) return "…";
    if (s && range === "d7") return `+${fmt(s.customers.week)} is hafte`;
    if (s && range === "d30") return `+${fmt(s.customers.month)} is mahine`;
    if (customersQ.isError) return "list load nahi hui";
    if (customersQ.isSuccess) return "aaj ka created_at nahi mila";
    return "…";
  })();
  const vendorHint = !s
    ? statsQ.isLoading
      ? "…"
      : "—"
    : `${fmt(s.vendors.blocked)} blocked${newVendors != null ? ` · +${fmt(newVendors)} naye` : ""}`;
  const leadHint = leadsQ.isSuccess && hasCreated(leadRows)
    ? `+${fmt(leadRows.filter((row) => inRange(row.created_at, start)).length)} is avadhi me`
    : s
      ? "kul"
      : "…";
  const staffHint = !s
    ? statsQ.isLoading
      ? "…"
      : "—"
    : range === "d7"
      ? `+${fmt(s.staff.week)} is hafte`
      : range === "d30"
        ? `+${fmt(s.staff.month)} is mahine`
        : "aaj ka alag hisaab nahi";

  const unverified = vendorsQ.isSuccess ? unverifiedCount(vendorRows) : null;
  const vendorTodoNote = vendorsQ.isError
    ? "list load nahi hui"
    : unverified == null && vendorsQ.isSuccess
      ? "verified / status field nahi mila"
      : capText("list", vendorsQ.data);
  const payout = todosQ.data ? payoutWaiting(todosQ.data.wallet, todosQ.data.staff) : { n: null, note: "" };
  const ads = todosQ.data ? adsWaiting([todosQ.data.offers, todosQ.data.banners, todosQ.data.campaigns]) : { n: null, note: "" };
  const tickets = todosQ.data ? feedbackOpen(todosQ.data.feedback) : { n: null, note: "" };
  const caps = [capText("vendors", vendorsQ.data), capText("customers", customersQ.data), capText("orders", ordersQ.data), capText("leads", leadsQ.data)].filter(Boolean);

  const countBars = [
    ordersQ.isSuccess ? { label: "Orders", value: datedOrders ? periodOrders.length : orderRows.length } : null,
    leadsQ.isSuccess ? { label: "Leads", value: hasCreated(leadRows) ? leadRows.filter((row) => inRange(row.created_at, start)).length : leadRows.length } : s ? { label: "Leads", value: s.leads } : null,
    s ? { label: "Vendors", value: s.vendors.total } : vendorsQ.isSuccess ? { label: "Vendors", value: vendorRows.length } : null,
  ].filter((row): row is { label: string; value: number } => !!row);

  const gmvValue = !moneyKnown
    ? null
    : ordersQ.isLoading
      ? "…"
      : !datedOrders
        ? "—"
        : gmv.seen === 0 && (gmv.count ?? 0) > 0
          ? "—"
          : inr(gmv.sum ?? 0);
  const gmvHint = !datedOrders
    ? "created_at nahi mila"
    : gmv.seen === 0 && (gmv.count ?? 0) > 0
      ? "in rows me amount khali"
      : (gmv.count ?? 0) === 0
        ? "koi order nahi"
        : gmv.seen < (gmv.count ?? 0)
          ? `${fmt(gmv.seen)} rows me raqam`
          : rangeLabel;

  return (
    <>
      {statsQ.isError && (
        <div className="mb-3">
          <ErrorBanner message={statsQ.error instanceof Error ? statsQ.error.message : "Stats load nahi hua"} onRetry={() => statsQ.refetch()} />
        </div>
      )}
      {ordersQ.isError && (
        <div className="mb-3">
          <ErrorBanner message={ordersQ.error instanceof Error ? ordersQ.error.message : "Orders load nahi hue"} onRetry={() => ordersQ.refetch()} />
        </div>
      )}
      {leadsQ.isError && (
        <div className="mb-3">
          <ErrorBanner message={leadsQ.error instanceof Error ? leadsQ.error.message : "Leads load nahi hue"} onRetry={() => leadsQ.refetch()} />
        </div>
      )}
      {vendorsQ.isError && (
        <div className="mb-3">
          <ErrorBanner message={vendorsQ.error instanceof Error ? vendorsQ.error.message : "Vendors load nahi hue"} onRetry={() => vendorsQ.refetch()} />
        </div>
      )}
      {customersQ.isError && (
        <div className="mb-3">
          <ErrorBanner message={customersQ.error instanceof Error ? customersQ.error.message : "Customers load nahi hue"} onRetry={() => customersQ.refetch()} />
        </div>
      )}

      <Chips>
        {RANGES.map((item) => (
          <Chip key={item.id} on={range === item.id} onClick={() => setRange(item.id)}>
            {item.label}
          </Chip>
        ))}
      </Chips>
      {caps.length > 0 && (
        <p className="mb-3 text-[12px] font-bold text-[#7b7a88]">List adhuri: {caps.join(" · ")}. Neeche ki ginti inhi rows se hai.</p>
      )}

      <KpiGrid>
        <Kpi highlight label="Customers" value={kpiValue(statsQ.isLoading, statsQ.isError, s?.customers.total ?? null)} hint={customerHint} />
        <Kpi
          label="Vendors"
          value={kpiValue(statsQ.isLoading, statsQ.isError, s?.vendors.total ?? null)}
          hint={vendorHint}
          hintTone={s && s.vendors.blocked > 0 ? "down" : "up"}
        />
        <Kpi label="Leads" value={kpiValue(statsQ.isLoading, statsQ.isError, s?.leads ?? null)} hint={leadHint} />
        <Kpi label="Staff" value={kpiValue(statsQ.isLoading, statsQ.isError, s?.staff.total ?? null)} hint={staffHint} />
        <Kpi label="Categories" value={kpiValue(statsQ.isLoading, statsQ.isError, s?.categories ?? null)} hint="Catalog ki ginti" />
        <Kpi
          label="Coin rate"
          value={statsQ.isLoading ? "…" : statsQ.isError || !s ? "—" : inr(s.coinRate)}
          hint={s ? `${fmt(s.activeGateways)} payment · ${fmt(s.activeLogistics)} delivery` : "…"}
        />
        {moneyKnown && (
          <Kpi
            label={`Orders (${rangeLabel})`}
            value={datedOrders ? fmt(gmv.count ?? 0) : "—"}
            hint={datedOrders ? rangeLabel : "created_at nahi mila"}
          />
        )}
        {moneyKnown && gmvValue != null && <Kpi label={`GMV (${rangeLabel})`} value={gmvValue} hint={gmvHint} />}
      </KpiGrid>
      {ordersQ.isSuccess && !orderRows.length && (
        <p className="mt-2 text-[12px] font-bold text-[#7b7a88]">Koi order nahi mila — GMV nahi nikala.</p>
      )}
      {ordersQ.isSuccess && orderRows.length > 0 && !moneyKnown && (
        <p className="mt-2 text-[12px] font-bold text-[#7b7a88]">Amount / total / total_inr / grand_total nahi mila — GMV nahi dikhaya.</p>
      )}

      <div className="ko-grid-2">
        <Panel title={datedOrders ? (range === "d30" ? "30 din · weekday" : "Is hafte") : "Live ginti"} aside={datedOrders ? rangeLabel : "stats"}>
          {ordersQ.isLoading && <div className="ko-empty">Load ho raha hai…</div>}
          {datedOrders && <Bars rows={week} />}
          {datedOrders && weekTotal === 0 && <p className="mt-2 text-[12px] font-bold text-[#7b7a88]">Is avadhi me koi order nahi.</p>}
          {showLiveBars && s && <Bars rows={[
            { label: "Customers", value: s.customers.total },
            { label: "Vendors", value: s.vendors.total },
            { label: "Staff", value: s.staff.total },
            { label: "Leads", value: s.leads },
            { label: "Categories", value: s.categories },
          ]} />}
          {showLiveBars && <p className="mt-2 text-[12px] font-bold text-[#7b7a88]">{liveNote}</p>}
          {ordersQ.isError && !s && <div className="ko-empty">Ginti nahi mili</div>}
        </Panel>
        <Panel title="Paise kahan se" aside={moneySplit ? rangeLabel : "yeh ginti hai"}>
          {ordersQ.isLoading && <div className="ko-empty">Load ho raha hai…</div>}
          {moneySplit && <Bars rows={moneySplit} />}
          {!moneySplit && !ordersQ.isLoading && countBars.length > 0 && <Bars rows={countBars} />}
          {!moneySplit && !ordersQ.isLoading && (
            <p className="mt-2 text-[12px] font-bold text-[#7b7a88]">
              Commission, ads aur subscription ke alag amount columns nahi mile.
              {!datedOrders && ordersQ.isSuccess ? " Orders par created_at nahi, isliye poori list ki ginti hai." : ""}
            </p>
          )}
          {!ordersQ.isLoading && !countBars.length && !moneySplit && <div className="ko-empty">Paise ka hisaab nahi mila</div>}
        </Panel>
      </div>

      <div className="mt-3.5">
        <Panel title="Aapka kaam baaki hai">
          <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
            <TodoLink
              to="/vendors"
              n={vendorsQ.isLoading ? "…" : unverified == null ? "—" : fmt(unverified)}
              label="Vendor verify baaki"
              note={vendorTodoNote}
            />
            <TodoLink
              to="/payouts"
              n={todosQ.isLoading ? "…" : payout.n == null ? "—" : fmt(payout.n)}
              label="Payout baaki"
              note={todosQ.isError ? "load nahi hua" : payout.note}
            />
            <TodoLink
              to="/ads"
              n={todosQ.isLoading ? "…" : ads.n == null ? "—" : fmt(ads.n)}
              label="Ads approve"
              note={todosQ.isError ? "load nahi hua" : ads.note}
            />
            <TodoLink
              to="/feedback"
              n={todosQ.isLoading ? "…" : tickets.n == null ? "—" : fmt(tickets.n)}
              label="Support tickets"
              note={todosQ.isError ? "load nahi hua" : tickets.note}
            />
          </div>
        </Panel>
      </div>

      <div className="ko-grid-2">
        <Panel title="Live activity" aside={rangeLabel}>
          {(ordersQ.isLoading || leadsQ.isLoading || vendorsQ.isLoading) && !activity.length && (
            <div className="ko-empty">Load ho raha hai…</div>
          )}
          {activity.length > 0 && activity.map((item) => (
            <Link key={item.key} to={item.to} className="flex items-start gap-2 border-b border-[#F1F1F5] py-2 text-inherit no-underline last:border-0">
              <span aria-hidden="true">{item.icon}</span>
              <p className="m-0 min-w-0 flex-1 text-[13px] font-semibold">{item.body}</p>
              <small className="whitespace-nowrap text-[11px] font-bold text-[#7b7a88]">{item.time}</small>
            </Link>
          ))}
          {!ordersQ.isLoading && !leadsQ.isLoading && !vendorsQ.isLoading && !activity.length && (
            <div className="ko-empty">Abhi koi order, lead ya vendor nahi dikha</div>
          )}
          {activity.length > 0 && !hasCreated(orderRows) && !hasCreated(leadRows) && !hasCreated(vendorRows) && (
            <p className="mt-2 text-[12px] font-bold text-[#7b7a88]">In rows par created_at nahi — samay filter nahi laga.</p>
          )}
        </Panel>
        <Panel
          title="Area wise"
          aside={areaView.via === "vendors · orders" ? (datedOrders ? `vendors · ${rangeLabel}` : "vendors · orders") : areaView.via || "—"}
        >
          {(vendorsQ.isLoading || ordersQ.isLoading || (!areas.rows.length && visitsQ.isLoading)) && !areaView.rows.length && (
            <div className="ko-empty">Load ho raha hai…</div>
          )}
          {areaView.rows.length > 0 && <Bars rows={areaView.rows} />}
          {areaView.via === "shop visits" && (
            <p className="mt-2 text-[12px] font-bold text-[#7b7a88]">Vendor area nahi mila — shop visits se.</p>
          )}
          {!vendorsQ.isLoading && !ordersQ.isLoading && !visitsQ.isLoading && !areaView.rows.length && (
            <div className="ko-empty">Area ka field nahi mila</div>
          )}
        </Panel>
      </div>
    </>
  );
}
