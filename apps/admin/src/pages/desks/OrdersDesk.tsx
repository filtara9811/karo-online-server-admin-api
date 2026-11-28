import { useMemo, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { apiFetch, asList, asRecord, num, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { Chip, Chips, DeskTable, Drawer, Pill, inr, when } from "@/components/admin/console-ui";

type Row = Record<string, unknown>;
type ChipId = "all" | "new" | "run" | "done" | "cancel" | "leads";
type Bucket = "new" | "run" | "done" | "cancel" | "other";
type ListResult = { rows: Row[]; total: number };

const NEW_STATUS = new Set(["pending", "placed", "new"]);
const RUN_STATUS = new Set(["accepted", "ready", "confirmed", "out_for_delivery"]);
const DONE_STATUS = new Set(["delivered"]);
const CANCEL_STATUS = new Set(["cancelled", "canceled", "refund", "refunded"]);
const MONEY_KEYS = ["amount", "total", "total_inr", "grand_total", "lead_price_inr"];
const PAY_KEYS = ["payment_status", "payment_mode", "pay_mode", "payment_method", "payment"];
const SOURCE_KEYS = ["source", "channel", "origin", "order_source", "via", "platform"];
const FIELD_HI: Record<string, string> = {
  id: "ID",
  code: "Order ID",
  status: "Status",
  visitor_name: "Grahak",
  customer_name: "Grahak",
  name: "Naam",
  visitor_phone: "Mobile",
  customer_phone: "Mobile",
  phone: "Mobile",
  whatsapp: "WhatsApp",
  total_inr: "Raqam",
  amount: "Raqam",
  total: "Raqam",
  grand_total: "Raqam",
  lead_price_inr: "Raqam",
  payment_status: "Payment",
  payment_mode: "Payment",
  pay_mode: "Payment",
  payment_method: "Payment",
  payment: "Payment",
  source: "Source",
  channel: "Source",
  vendor_id: "Vendor ID",
  customer_id: "Customer ID",
  accepted_vendor_id: "Vendor ID",
  address: "Pata",
  note: "Note",
  created_at: "Samay",
  updated_at: "Update",
  sub_category_name: "Category",
  business_name: "Dukaan",
};

function norm(v: unknown) {
  return str(v).trim().toLowerCase().replace(/[\s-]+/g, "_");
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

function idOf(v: unknown) {
  return typeof v === "string" || typeof v === "number" ? String(v) : "";
}

function isSecret(key: string) {
  return /password|token|secret|metadata|authorization|api_key|apikey|otp|refresh|cookie|session/i.test(key);
}

function isKycKey(key: string) {
  return /(aadhaar|aadhar|gstin|(^|_)pan($|_)|(^|_)gst($|_))/i.test(key);
}

function kycLabel(v: unknown) {
  const text = str(v).replace(/\s/g, "");
  if (!text) return "Nahi";
  if (text.length <= 4) return "Haan";
  return `Haan · ****${text.slice(-4)}`;
}

function bucketOf(status: unknown): Bucket {
  const value = norm(status);
  if (NEW_STATUS.has(value)) return "new";
  if (RUN_STATUS.has(value)) return "run";
  if (DONE_STATUS.has(value)) return "done";
  if (CANCEL_STATUS.has(value)) return "cancel";
  return "other";
}

function pillFor(status: unknown): { tone: "ok" | "pd" | "rj" | "su" | "bl"; label: string } {
  const value = norm(status);
  if (!value) return { tone: "su", label: "—" };
  if (NEW_STATUS.has(value)) return { tone: "pd", label: "Naya" };
  if (value === "out_for_delivery") return { tone: "bl", label: "Raste me" };
  if (value === "ready") return { tone: "bl", label: "Taiyar" };
  if (RUN_STATUS.has(value)) return { tone: "bl", label: "Chal raha" };
  if (DONE_STATUS.has(value)) return { tone: "ok", label: "Delivered" };
  if (value === "refund" || value === "refunded") return { tone: "rj", label: "Refund" };
  if (value === "cancelled" || value === "canceled") return { tone: "rj", label: "Cancel" };
  if (value === "completed" || value === "complete") return { tone: "ok", label: str(status).trim() };
  return { tone: "su", label: str(status).trim() };
}

function moneyOf(row: Row): number | null {
  for (const key of MONEY_KEYS) {
    if (row[key] == null || row[key] === "") continue;
    const n = Number(row[key]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function firstText(row: Row, keys: string[]) {
  for (const key of keys) {
    if (row[key] == null || typeof row[key] === "object") continue;
    const value = str(row[key]).trim();
    if (value) return value;
  }
  return "";
}

function sourceOf(row: Row) {
  const raw = firstText(row, SOURCE_KEYS);
  if (!raw) return "";
  const value = raw.toLowerCase();
  if (value.includes("qr")) return "QR";
  if (value.includes("web")) return "Web";
  if (value.includes("app") || value.includes("android") || value.includes("ios")) return "App";
  return raw;
}

function hasKey(rows: Row[], keys: string[]) {
  return rows.some((row) => keys.some((key) => row[key] != null && typeof row[key] !== "object" && str(row[key]).trim() !== ""));
}

function customerLabel(row: Row) {
  const name = safeName(str(row.visitor_name || row.customer_name || row.name));
  if (name) return name;
  const phone = str(row.visitor_phone || row.customer_phone || row.phone || row.whatsapp).trim();
  if (phone) return maskPhone(phone);
  return "—";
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

function vendorLabel(row: Row, map: Map<string, Row>) {
  const named = safeName(str(row.vendor_name || row.business_name || row.shop_name));
  if (named) return named;
  const id = idOf(row.vendor_id) || idOf(row.accepted_vendor_id);
  const hit = id ? map.get(id) : undefined;
  if (!hit) return "—";
  return safeName(str(hit.business_name || hit.owner_name || hit.name)) || "—";
}

function orderCode(row: Row) {
  return str(row.code || row.order_id || row.id, "—");
}

function rowKey(row: Row, index: number) {
  return `${oid(row)}-${index}`;
}

function oid(row: Row) {
  return idOf(row.id) || idOf(row.code) || `${norm(row.status)}-${str(row.created_at)}-${customerLabel(row)}`;
}

function fieldLabel(key: string) {
  return FIELD_HI[key] ?? key.replace(/_/g, " ");
}

function formatValue(key: string, value: unknown): string | null {
  if (value == null || value === "" || typeof value === "object") return null;
  if (isKycKey(key)) {
    const label = kycLabel(value);
    return label === "Nahi" ? null : label;
  }
  if (/phone|whatsapp|mobile/i.test(key)) return String(value);
  if (typeof value === "boolean") return value ? "Haan" : "Nahi";
  const text = String(value);
  if (!text.trim()) return null;
  if (/_at$/.test(key)) return when(text);
  return text.length > 600 ? `${text.slice(0, 600)}…` : text;
}

function asItemArray(value: unknown): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim().startsWith("[")) return null;
  try {
    const parsed = JSON.parse(value) as unknown;
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function itemLine(item: unknown) {
  if (item == null || typeof item !== "object") {
    const text = str(item).trim();
    return text.length > 180 ? `${text.slice(0, 180)}…` : text;
  }
  const row = item as Row;
  const name = str(row.name || row.title || row.product_name || row.item).trim() || "Saman";
  const qty = row.qty ?? row.quantity ?? row.count;
  const price = row.price ?? row.amount ?? row.total;
  const bits = [name];
  if (qty != null && qty !== "") bits.push(`× ${str(qty)}`);
  if (price != null && price !== "" && Number.isFinite(Number(price))) bits.push(inr(price));
  const line = bits.join(" ");
  return line.length > 180 ? `${line.slice(0, 180)}…` : line;
}

function drawerFields(row: Row) {
  const keys = Object.keys(row);
  const preferred = ["code", "id", "status", "visitor_name", "customer_name", "name", "visitor_phone", "customer_phone", "phone", "whatsapp", "total_inr", "amount", "total", "grand_total", "lead_price_inr", "payment_status", "payment_mode", "pay_mode", "payment_method", "payment", "source", "channel", "origin", "vendor_id", "accepted_vendor_id", "customer_id", "address", "note", "sub_category_name", "created_at", "updated_at"];
  const ordered = [...preferred.filter((key) => keys.includes(key)), ...keys.filter((key) => !preferred.includes(key)).sort()];
  const fields: { key: string; label: string; value: string }[] = [];
  for (const key of ordered) {
    if (key === "items" || isSecret(key)) continue;
    const value = formatValue(key, row[key]);
    if (value == null) continue;
    fields.push({ key, label: fieldLabel(key), value });
  }
  return fields;
}

async function loadList(path: string): Promise<ListResult> {
  const raw = await apiFetch(path);
  const rows = asList(raw);
  const count = asRecord(raw).count;
  return { rows, total: count == null ? rows.length : num(count, rows.length) };
}

function errText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function Click({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="block w-full cursor-pointer border-0 bg-transparent p-0 text-left font-semibold text-inherit">
      {children}
    </button>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 border-b border-[#F1F1F5] py-2 text-[13px]">
      <span className="shrink-0 font-bold text-[#7b7a88]">{label}</span>
      <b className="min-w-0 break-words text-right">{value}</b>
    </div>
  );
}

export default function OrdersDesk() {
  const [chip, setChip] = useState<ChipId>("all");
  const [openId, setOpenId] = useState<string | null>(null);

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

  const orderRows = ordersQ.data?.rows ?? [];
  const leadRows = leadsQ.data?.rows ?? [];
  const vendorMap = useMemo(() => indexById(vendorsQ.data?.rows ?? []), [vendorsQ.data]);
  const counts = useMemo(() => {
    const base = { new: 0, run: 0, done: 0, cancel: 0, other: 0 };
    for (const row of orderRows) base[bucketOf(row.status)] += 1;
    return base;
  }, [orderRows]);
  const shown = chip === "leads"
    ? leadRows
    : chip === "all"
      ? orderRows
      : orderRows.filter((row) => bucketOf(row.status) === chip);
  const activeQ = chip === "leads" ? leadsQ : ordersQ;
  const open = (chip === "leads" ? leadRows : orderRows).find((row) => oid(row) === openId) ?? null;
  const itemLines = open ? (asItemArray(open.items) ?? []).map(itemLine).filter(Boolean) : [];
  const missing: string[] = [];
  if (ordersQ.isSuccess && chip !== "leads") {
    if (!hasKey(orderRows, MONEY_KEYS)) missing.push("raqam");
    if (!hasKey(orderRows, PAY_KEYS)) missing.push("payment");
    if (!hasKey(orderRows, SOURCE_KEYS)) missing.push("source");
  }

  function choose(next: ChipId) {
    setChip(next);
    setOpenId(null);
  }

  const columns = [
    {
      key: "id",
      label: "Order",
      render: (row: Row) => <Click onClick={() => setOpenId(oid(row))}>{orderCode(row)}</Click>,
    },
    {
      key: "customer",
      label: "Customer",
      render: (row: Row) => <Click onClick={() => setOpenId(oid(row))}>{customerLabel(row)}</Click>,
    },
    {
      key: "vendor",
      label: "Vendor",
      render: (row: Row) => <Click onClick={() => setOpenId(oid(row))}>{vendorLabel(row, vendorMap)}</Click>,
    },
    {
      key: "amount",
      label: "Raqam",
      render: (row: Row) => {
        const amount = moneyOf(row);
        return <Click onClick={() => setOpenId(oid(row))}>{amount == null ? "—" : inr(amount)}</Click>;
      },
    },
    {
      key: "payment",
      label: "Payment",
      render: (row: Row) => <Click onClick={() => setOpenId(oid(row))}>{firstText(row, PAY_KEYS) || "—"}</Click>,
    },
    {
      key: "source",
      label: "Source",
      render: (row: Row) => <Click onClick={() => setOpenId(oid(row))}>{sourceOf(row) || "—"}</Click>,
    },
    {
      key: "status",
      label: "Status",
      render: (row: Row) => {
        const pill = pillFor(row.status);
        return (
          <Click onClick={() => setOpenId(oid(row))}>
            <Pill tone={pill.tone}>{pill.label}</Pill>
          </Click>
        );
      },
    },
  ];

  const chipCount = (id: ChipId) => {
    if (id === "leads") {
      if (leadsQ.isLoading) return "…";
      if (leadsQ.isError) return "—";
      return leadRows.length.toLocaleString("en-IN");
    }
    if (ordersQ.isLoading) return "…";
    if (ordersQ.isError) return "—";
    if (id === "all") return orderRows.length.toLocaleString("en-IN");
    return counts[id].toLocaleString("en-IN");
  };

  return (
    <>
      <Chips>
        <Chip on={chip === "all"} onClick={() => choose("all")}>Sab {chipCount("all")}</Chip>
        <Chip on={chip === "new"} onClick={() => choose("new")}>Naye {chipCount("new")}</Chip>
        <Chip on={chip === "run"} onClick={() => choose("run")}>Chal rahe {chipCount("run")}</Chip>
        <Chip on={chip === "done"} onClick={() => choose("done")}>Delivered {chipCount("done")}</Chip>
        <Chip on={chip === "cancel"} onClick={() => choose("cancel")}>Cancel / Refund {chipCount("cancel")}</Chip>
        <Chip on={chip === "leads"} onClick={() => choose("leads")}>Leads {chipCount("leads")}</Chip>
      </Chips>

      {ordersQ.isSuccess && ordersQ.data.total > orderRows.length && chip !== "leads" && (
        <p className="mb-2 text-[12px] font-bold text-[#7b7a88]">
          Server par {ordersQ.data.total.toLocaleString("en-IN")} orders hain. Yahan pehli {orderRows.length.toLocaleString("en-IN")} dikh rahi hain.
        </p>
      )}
      {chip !== "leads" && counts.other > 0 && (
        <p className="mb-2 text-[12px] font-bold text-[#7b7a88]">
          {counts.other.toLocaleString("en-IN")} orders ka status Sab me hai — Naye, Chal rahe, Delivered ya Cancel me map nahi hua.
        </p>
      )}
      {missing.length > 0 && (
        <p className="mb-2 text-[12px] font-bold text-[#7b7a88]">{missing.join(", ")} ka field nahi mila — column me dash hai.</p>
      )}
      {vendorsQ.isError && <p className="mb-2 text-[12px] font-bold text-[#7b7a88]">Vendor naam load nahi hua.</p>}
      {activeQ.isError && (
        <div className="mb-3">
          <ErrorBanner message={errText(activeQ.error, "List load nahi hui")} onRetry={() => activeQ.refetch()} />
        </div>
      )}
      {activeQ.isLoading && <div className="ko-empty">Load ho raha hai…</div>}
      {activeQ.isSuccess && (
        <DeskTable
          columns={columns}
          rows={shown}
          rowKey={rowKey}
          empty={chip === "leads" ? "Koi lead nahi mila" : "Is filter me koi order nahi"}
        />
      )}

      {open && (
        <Drawer
          title={orderCode(open)}
          subtitle={[customerLabel(open), vendorLabel(open, vendorMap)].filter((part) => part !== "—").join(" · ") || undefined}
          onClose={() => setOpenId(null)}
        >
          <div className="mb-3">
            <Pill tone={pillFor(open.status).tone}>{pillFor(open.status).label}</Pill>
          </div>
          {vendorLabel(open, vendorMap) !== "—" && <Line label="Vendor" value={vendorLabel(open, vendorMap)} />}
          {drawerFields(open).map((field) => (
            <Line key={field.key} label={field.label} value={field.value} />
          ))}
          {itemLines.length > 0 && (
            <div className="mt-3">
              <b className="text-[13px]">Items</b>
              {itemLines.map((line, index) => (
                <p key={`${line}-${index}`} className="my-1 text-[13px] font-semibold">{line}</p>
              ))}
            </div>
          )}
        </Drawer>
      )}
    </>
  );
}
