import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, asRecord, bool, num, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { Banner, Bars, Btn, Chip, Chips, DeskTable, Drawer, Field, Kpi, KpiGrid, Panel, Pill, TextArea, TextInput } from "@/components/admin/console-ui";

type Row = Record<string, unknown>;
type Tab = "vendors" | "customers";
type Draft = { status: string; blocked: "" | "yes" | "no"; plan: string; trade: string; place: string };
type SortKey = "name" | "new" | "blocked";
type Note = { tone: "ok" | "bad"; text: string } | null;
type ListResult = { rows: Row[]; total: number };

const EMPTY: Draft = { status: "", blocked: "", plan: "", trade: "", place: "" };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AREA_FIELDS = ["area", "locality", "zone", "city"] as const;

function norm(v: unknown) {
  return str(v).trim().toLowerCase();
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

function kycLabel(v: unknown) {
  const text = str(v).replace(/\s/g, "");
  if (!text || text === "null") return "Nahi";
  if (text.length <= 4) return "Haan";
  return `Haan · ****${text.slice(-4)}`;
}

function isSecret(key: string) {
  return /password|token|secret|metadata|authorization|api_key|apikey|otp|refresh|cookie|session/i.test(key);
}

function isKycKey(key: string) {
  return /(aadhaar|aadhar|gstin|(^|_)pan($|_)|(^|_)gst($|_))/i.test(key);
}

function isBlocked(row: Row) {
  return bool(row.is_blocked) || norm(row.status) === "blocked";
}

function isActive(row: Row) {
  if (isBlocked(row)) return false;
  const status = norm(row.status);
  return !status || status === "active" || status === "ok" || status === "approved" || status === "live";
}

function statusLabel(row: Row) {
  if (isBlocked(row)) return "Blocked";
  const status = str(row.status).trim();
  if (status) return status;
  return "Active";
}

function statusTone(row: Row): "ok" | "pd" | "rj" | "su" | "bl" {
  if (isBlocked(row)) return "rj";
  if (isActive(row)) return "ok";
  return "pd";
}

function areaOf(row: Row) {
  for (const key of AREA_FIELDS) {
    const value = str(row[key]).trim();
    if (value) return value;
  }
  return "";
}

function tradeOf(row: Row) {
  return str(row.trade || row.category || row.deals_in || row.business_type).trim();
}

function phoneOf(row: Row) {
  for (const key of ["phone", "whatsapp", "mobile", "mobile_number", "contact_phone"]) {
    const value = str(row[key]).trim();
    if (value) return value;
  }
  return "";
}

function emailOf(row: Row) {
  return str(row.email || row.manager_email).trim();
}

function displayName(row: Row, tab: Tab) {
  const raw = tab === "vendors"
    ? str(row.business_name || row.owner_name || row.name).trim()
    : str(row.name || row.owner_name).trim();
  if (!raw) return "Naam nahi";
  return looksPhone(raw) ? maskPhone(raw) : raw;
}

function rid(row: Row) {
  return str(row.user_id || row.id || `${phoneOf(row)}-${displayName(row, "vendors")}`);
}

function timeOf(row: Row) {
  const t = Date.parse(str(row.created_at));
  return Number.isFinite(t) ? t : 0;
}

function ordersCount(row: Row): number | null {
  for (const key of ["orders", "orders_count", "order_count", "orders30", "orders_30"]) {
    if (row[key] == null || row[key] === "") continue;
    const n = Number(row[key]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function kycRaw(row: Row, keys: string[]) {
  for (const key of keys) {
    if (key in row) return row[key];
  }
  return "";
}

function unique(rows: Row[], key: string) {
  const set = new Set<string>();
  for (const row of rows) {
    const value = str(row[key]).trim();
    if (value) set.add(value);
  }
  return [...set].sort((a, b) => a.localeCompare(b, "en-IN"));
}

function filtersOn(draft: Draft) {
  return Boolean(draft.status || draft.blocked || draft.plan || draft.trade.trim() || draft.place.trim());
}

function groupCount(rows: Row[], pick: (row: Row) => string) {
  const map = new Map<string, number>();
  for (const row of rows) {
    const label = pick(row).trim();
    if (!label) continue;
    map.set(label, (map.get(label) ?? 0) + 1);
  }
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([label, value]) => ({ label, value }));
}

function errText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function asBlocked(value: string): Draft["blocked"] {
  return value === "yes" || value === "no" ? value : "";
}

function asSort(value: string): SortKey {
  return value === "new" || value === "blocked" ? value : "name";
}

async function loadList(path: string): Promise<ListResult> {
  const raw = await apiFetch(path);
  const rows = asList(raw);
  const count = asRecord(raw).count;
  return { rows, total: count == null ? rows.length : num(count, rows.length) };
}

function draftResult(data: unknown) {
  const top = asRecord(data);
  const row = asRecord(top.row ?? top);
  const id = str(row.id || top.id);
  const status = str(row.status || top.status);
  const parts = ["Draft save ho gaya. SMS nahi bheja gaya."];
  if (status) parts.push(`Status: ${status}.`);
  if (id) parts.push(`ID: ${id}.`);
  return parts.join(" ");
}

function csvEscape(value: string) {
  return `"${value.replace(/"/g, '""')}"`;
}

function itemText(value: unknown) {
  const list = Array.isArray(value) ? value : null;
  if (!list) return "";
  return list
    .map((item) => {
      if (item == null || typeof item !== "object") {
        const text = str(item).trim();
        return text.length > 180 ? `${text.slice(0, 180)}…` : text;
      }
      const row = item as Row;
      const name = str(row.name || row.title || row.product_name).trim();
      return name.length > 180 ? `${name.slice(0, 180)}…` : name;
    })
    .filter(Boolean)
    .join(" | ");
}

function downloadCsv(tab: Tab, rows: Row[]) {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (seen.has(key) || isSecret(key)) continue;
      const value = row[key];
      if (value == null || value === "") continue;
      if (typeof value === "object" && !Array.isArray(value)) continue;
      if (typeof value === "string" && value.length > 500) continue;
      seen.add(key);
      keys.push(key);
    }
  }
  if (!keys.length) return false;
  const lines = [keys.map(csvEscape).join(",")];
  for (const row of rows) {
    lines.push(keys.map((key) => {
      const value = row[key];
      if (value == null || value === "") return csvEscape("");
      if (/phone|whatsapp|mobile/i.test(key) && typeof value !== "object") return csvEscape(maskPhone(String(value)));
      if (isKycKey(key)) return csvEscape(kycLabel(value));
      if (Array.isArray(value)) return csvEscape(itemText(value));
      if (typeof value === "object") return csvEscape("");
      return csvEscape(String(value));
    }).join(","));
  }
  const blob = new Blob([`\uFEFF${lines.join("\n")}`], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = tab === "vendors" ? "vendors.csv" : "customers.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  return true;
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

export default function DataCenterDesk() {
  const [params] = useSearchParams();
  const paramQ = params.get("q") ?? "";
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>(params.get("tab") === "customers" ? "customers" : "vendors");
  const [q, setQ] = useState(paramQ);
  const [quick, setQuick] = useState("");
  const [sort, setSort] = useState<SortKey>("name");
  const [applied, setApplied] = useState<Draft>(EMPTY);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [filterOpen, setFilterOpen] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [banner, setBanner] = useState<Note>(null);
  const [busy, setBusy] = useState<"block" | "note" | "remind" | null>(null);

  useEffect(() => {
    setQ(paramQ);
  }, [paramQ]);

  const vendorsQ = useQuery({
    queryKey: ["desk-vendors"],
    queryFn: () => loadList("/v1/admin/vendors?limit=500"),
  });
  const customersQ = useQuery({
    queryKey: ["desk-customers"],
    queryFn: () => loadList("/v1/admin/customers?limit=500"),
  });

  const activeQ = tab === "vendors" ? vendorsQ : customersQ;
  const source = tab === "vendors" ? vendorsQ.data?.rows ?? [] : customersQ.data?.rows ?? [];
  const sourceRef = useRef<Row[]>([]);
  sourceRef.current = source;

  useEffect(() => {
    if (!openId) return;
    const row = sourceRef.current.find((item) => rid(item) === openId);
    setNote(row ? str(row.admin_notes) : "");
  }, [openId]);

  const statusValues = useMemo(
    () => unique(source, "status").filter((value) => !["active", "blocked", "ok", "approved", "live"].includes(value.toLowerCase())),
    [source],
  );
  const allStatuses = useMemo(() => unique(source, "status"), [source]);
  const planValues = useMemo(() => unique(source, "plan"), [source]);
  const areaKnown = source.some((row) => areaOf(row));
  const tradeKnown = source.some((row) => tradeOf(row));
  const kycOn = {
    aadhaar: source.some((row) => "aadhaar" in row || "aadhar" in row),
    pan: source.some((row) => "pan" in row),
    gst: source.some((row) => "gst" in row),
  };

  const filtered = useMemo(() => {
    const query = q.trim().toLowerCase();
    const trade = applied.trade.trim().toLowerCase();
    const place = applied.place.trim().toLowerCase();
    const list = source.filter((row) => {
      if (query) {
        const fields = ["name", "phone", "whatsapp", "mobile", "mobile_number", "contact_phone", "business_name", "owner_name", "email", "manager_email", "area", "locality", "city", "zone", "id", "user_id"];
        const hit = fields.some((key) => {
          const raw = str(row[key]).toLowerCase();
          if (!raw) return false;
          if (raw.includes(query)) return true;
          return /phone|whatsapp|mobile/.test(key) && maskPhone(raw).toLowerCase().includes(query);
        });
        if (!hit) return false;
      }
      if (applied.status && norm(row.status) !== norm(applied.status)) return false;
      if (applied.blocked === "yes" && !isBlocked(row)) return false;
      if (applied.blocked === "no" && isBlocked(row)) return false;
      if (applied.plan && norm(row.plan) !== norm(applied.plan)) return false;
      if (trade) {
        const blob = [row.trade, row.category, row.deals_in, row.business_type].map((value) => str(value).toLowerCase()).join(" ");
        if (!blob.includes(trade)) return false;
      }
      if (place) {
        const blob = [row.area, row.locality, row.city, row.zone, row.address].map((value) => str(value).toLowerCase()).join(" ");
        if (!blob.includes(place)) return false;
      }
      if (quick === "active" && !isActive(row)) return false;
      if (quick === "blocked" && !isBlocked(row)) return false;
      if (quick.startsWith("status:") && norm(row.status) !== norm(quick.slice(7))) return false;
      if (quick.startsWith("plan:") && norm(row.plan) !== norm(quick.slice(5))) return false;
      return true;
    });
    list.sort((a, b) => {
      if (sort === "blocked") {
        const diff = Number(isBlocked(b)) - Number(isBlocked(a));
        if (diff) return diff;
      }
      if (sort === "new") return timeOf(b) - timeOf(a);
      return displayName(a, tab).localeCompare(displayName(b, tab), "en-IN");
    });
    return list;
  }, [source, q, applied, quick, sort, tab]);

  const open = source.find((row) => rid(row) === openId) ?? null;
  const userId = open ? str(open.user_id) : "";
  const uuidOk = UUID.test(userId);
  const ready = activeQ.isSuccess;
  const activeCount = source.filter(isActive).length;
  const blockedCount = source.filter(isBlocked).length;
  const areaCount = new Set(filtered.map(areaOf).filter(Boolean)).size;

  function switchTab(next: Tab) {
    setTab(next);
    setQuick("");
    setApplied(EMPTY);
    setDraft(EMPTY);
    setOpenId(null);
    setFilterOpen(false);
    setBanner(null);
  }

  function openFilter() {
    setOpenId(null);
    setDraft(applied);
    setFilterOpen(true);
  }

  function openRow(id: string) {
    setFilterOpen(false);
    setBanner(null);
    setOpenId(id);
  }

  async function toggleBlock() {
    if (!open || !uuidOk) return;
    const next = !isBlocked(open);
    if (!window.confirm(next ? "Is user ko block karein?" : "Is user ko unblock karein?")) return;
    setBusy("block");
    try {
      await apiFetch(`/v1/admin/users/${userId}/block`, {
        method: "POST",
        body: JSON.stringify({ blocked: next }),
      });
      await qc.invalidateQueries({ queryKey: ["desk-vendors"] });
      await qc.invalidateQueries({ queryKey: ["desk-customers"] });
      setBanner({ tone: "ok", text: next ? "Block ho gaya." : "Unblock ho gaya." });
    } catch (error) {
      setBanner({ tone: "bad", text: errText(error, "Block nahi hua") });
    } finally {
      setBusy(null);
    }
  }

  async function saveNote() {
    if (!uuidOk) return;
    setBusy("note");
    try {
      await apiFetch(`/v1/admin/users/${userId}/${tab === "vendors" ? "vendor" : "customer"}`, {
        method: "PATCH",
        body: JSON.stringify({ admin_notes: note.trim() }),
      });
      await qc.invalidateQueries({ queryKey: [tab === "vendors" ? "desk-vendors" : "desk-customers"] });
      setBanner({ tone: "ok", text: "Note save ho gaya." });
    } catch (error) {
      setBanner({ tone: "bad", text: errText(error, "Note save nahi hua") });
    } finally {
      setBusy(null);
    }
  }

  async function remind() {
    if (!filtered.length) return;
    if (!window.confirm("Sirf draft save hoga. SMS nahi jayega. Jaari rakhein?")) return;
    setBusy("remind");
    const title = tab === "vendors" ? "Vendor reminder" : "Customer reminder";
    const message = tab === "vendors"
      ? `Filter me ${filtered.length} vendor. Yeh draft hai. SMS abhi nahi ja raha.`
      : `Filter me ${filtered.length} customer. Yeh draft hai. SMS abhi nahi ja raha.`;
    try {
      const saved = await apiFetch("/v1/admin/table/notification_campaigns", {
        method: "POST",
        body: JSON.stringify({ title, message, audience: tab, status: "draft" }),
      });
      await qc.invalidateQueries({ queryKey: ["admin-table", "notification_campaigns"] });
      setBanner({ tone: "ok", text: draftResult(saved) });
    } catch (error) {
      setBanner({ tone: "bad", text: errText(error, "Draft save nahi hua") });
    } finally {
      setBusy(null);
    }
  }

  const columns = [
    { key: "name", label: "Naam", render: (row: Row) => <Click onClick={() => openRow(rid(row))}>{displayName(row, tab)}</Click> },
    { key: "phone", label: "Mobile", render: (row: Row) => <Click onClick={() => openRow(rid(row))}>{phoneOf(row) ? maskPhone(phoneOf(row)) : "—"}</Click> },
    { key: "area", label: "Jagah", render: (row: Row) => <Click onClick={() => openRow(rid(row))}>{areaOf(row) || "—"}</Click> },
    { key: "plan", label: "Plan", render: (row: Row) => <Click onClick={() => openRow(rid(row))}>{str(row.plan).trim() || "—"}</Click> },
    {
      key: "status",
      label: "Status",
      render: (row: Row) => (
        <Click onClick={() => openRow(rid(row))}>
          <Pill tone={statusTone(row)}>{statusLabel(row)}</Pill>
        </Click>
      ),
    },
    { key: "trade", label: "Kaam", render: (row: Row) => <Click onClick={() => openRow(rid(row))}>{tradeOf(row) || "—"}</Click> },
  ];

  const orderN = open ? ordersCount(open) : null;

  return (
    <>
      {banner && !openId && <Banner tone={banner.tone}>{banner.text}</Banner>}
      {activeQ.isError && (
        <div className="mb-3">
          <ErrorBanner message={errText(activeQ.error, "List load nahi hui")} onRetry={() => activeQ.refetch()} />
        </div>
      )}

      <Chips>
        <Chip on={tab === "vendors"} onClick={() => switchTab("vendors")}>
          Vendors {vendorsQ.isSuccess ? fmtCount(vendorsQ.data.rows.length) : ""}
        </Chip>
        <Chip on={tab === "customers"} onClick={() => switchTab("customers")}>
          Customers {customersQ.isSuccess ? fmtCount(customersQ.data.rows.length) : ""}
        </Chip>
      </Chips>
      {activeQ.isSuccess && activeQ.data.total > activeQ.data.rows.length && (
        <p className="mb-3 text-[12.5px] font-bold text-[#7b7a88]">
          Server par {activeQ.data.total.toLocaleString("en-IN")} hain. Yahan pehli {activeQ.data.rows.length.toLocaleString("en-IN")} dikh rahi hain.
        </p>
      )}

      <div className="mb-3">
        <TextInput
          value={q}
          onChange={(event) => setQ(event.target.value)}
          placeholder={tab === "vendors" ? "Naam, mobile, dukaan, email, area, ID" : "Naam, mobile, email, area, ID"}
          aria-label="Khoj"
        />
      </div>

      <Chips>
        <Chip on={quick === "active"} onClick={() => setQuick((current) => (current === "active" ? "" : "active"))}>
          Active {ready ? `(${activeCount})` : ""}
        </Chip>
        <Chip on={quick === "blocked"} onClick={() => setQuick((current) => (current === "blocked" ? "" : "blocked"))}>
          Blocked {ready ? `(${blockedCount})` : ""}
        </Chip>
        {statusValues.map((value) => (
          <Chip key={value} on={quick === `status:${value}`} onClick={() => setQuick((current) => (current === `status:${value}` ? "" : `status:${value}`))}>
            {value} {ready ? `(${source.filter((row) => norm(row.status) === norm(value)).length})` : ""}
          </Chip>
        ))}
        {planValues.slice(0, 8).map((value) => (
          <Chip key={value} on={quick === `plan:${value}`} onClick={() => setQuick((current) => (current === `plan:${value}` ? "" : `plan:${value}`))}>
            {value} {ready ? `(${source.filter((row) => norm(row.plan) === norm(value)).length})` : ""}
          </Chip>
        ))}
        <Chip on={filtersOn(applied)} onClick={openFilter}>{filtersOn(applied) ? "Filter laga" : "Filter"}</Chip>
      </Chips>
      {planValues.length > 8 && <p className="mb-3 text-[12px] font-bold text-[#7b7a88]">Baaki plan filter drawer me hain.</p>}

      <KpiGrid>
        <Kpi label="Kul" value={ready ? filtered.length.toLocaleString("en-IN") : activeQ.isError ? "—" : "…"} hint="is filter me" />
        <Kpi label="Active" value={ready ? filtered.filter(isActive).length.toLocaleString("en-IN") : "…"} />
        <Kpi label="Blocked" value={ready ? filtered.filter(isBlocked).length.toLocaleString("en-IN") : "…"} hintTone={filtered.some(isBlocked) ? "down" : "up"} />
        <Kpi label="Ilaaka" value={!ready ? "…" : areaKnown ? areaCount.toLocaleString("en-IN") : "—"} hint={areaKnown ? "area / city" : "area field nahi"} />
      </KpiGrid>

      <div className="ko-grid-2">
        <Panel title="Area" aside={areaKnown ? "filtered" : "—"}>
          {activeQ.isLoading && <div className="ko-empty">Load ho raha hai…</div>}
          {ready && groupCount(filtered, areaOf).length > 0 && <Bars rows={groupCount(filtered, areaOf)} />}
          {ready && !groupCount(filtered, areaOf).length && <div className="ko-empty">{areaKnown ? "Is filter me area nahi mila" : "Area ka field nahi mila"}</div>}
        </Panel>
        <Panel title="Kaam / category" aside={tradeKnown ? "filtered" : "—"}>
          {activeQ.isLoading && <div className="ko-empty">Load ho raha hai…</div>}
          {ready && groupCount(filtered, tradeOf).length > 0 && <Bars rows={groupCount(filtered, tradeOf)} />}
          {ready && !groupCount(filtered, tradeOf).length && <div className="ko-empty">{tradeKnown ? "Is filter me category nahi mili" : "Category ka field nahi mila"}</div>}
        </Panel>
      </div>

      <div className="mb-2 mt-3.5 flex items-center justify-between gap-2">
        <b>{ready ? `${filtered.length.toLocaleString("en-IN")} ${tab === "vendors" ? "vendor" : "customer"}` : "Load ho raha hai…"}</b>
        <select className="ko-in" style={{ width: 180 }} value={sort} onChange={(event) => setSort(asSort(event.target.value))} aria-label="Sort">
          <option value="name">Naam</option>
          <option value="new">Naye pehle</option>
          <option value="blocked">Blocked pehle</option>
        </select>
      </div>

      {activeQ.isLoading && <div className="ko-empty">Load ho raha hai…</div>}
      {ready && (
        <DeskTable
          columns={columns}
          rows={filtered}
          rowKey={(row, index) => `${rid(row)}-${index}`}
          empty="Is filter me koi nahi mila"
        />
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        <Btn
          disabled={!filtered.length}
          onClick={() => {
            if (!downloadCsv(tab, filtered)) setBanner({ tone: "bad", text: "CSV ke liye column nahi mile" });
          }}
        >
          CSV
        </Btn>
        <Btn onClick={() => window.print()}>PDF</Btn>
        <Btn tone="dark" disabled={!filtered.length || busy === "remind"} onClick={remind}>
          Reminder ({filtered.length})
        </Btn>
      </div>

      {filterOpen && (
        <Drawer
          title="Filter"
          subtitle={tab === "vendors" ? "Vendors" : "Customers"}
          onClose={() => setFilterOpen(false)}
          footer={
            <>
              <Btn onClick={() => { setDraft(EMPTY); setApplied(EMPTY); setFilterOpen(false); }}>Reset</Btn>
              <Btn tone="orange" onClick={() => { setApplied(draft); setFilterOpen(false); }}>Lagayein</Btn>
            </>
          }
        >
          <Field label="Status">
            <select className="ko-in" value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value })}>
              <option value="">Sab</option>
              {allStatuses.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </Field>
          <Field label="Blocked">
            <select className="ko-in" value={draft.blocked} onChange={(event) => setDraft({ ...draft, blocked: asBlocked(event.target.value) })}>
              <option value="">Sab</option>
              <option value="yes">Haan</option>
              <option value="no">Nahi</option>
            </select>
          </Field>
          <Field label="Plan">
            <select className="ko-in" value={draft.plan} onChange={(event) => setDraft({ ...draft, plan: event.target.value })}>
              <option value="">Sab</option>
              {planValues.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </Field>
          <Field label="Trade / category">
            <TextInput value={draft.trade} onChange={(event) => setDraft({ ...draft, trade: event.target.value })} placeholder="Trade ya category" />
          </Field>
          <Field label="Shehar / area">
            <TextInput value={draft.place} onChange={(event) => setDraft({ ...draft, place: event.target.value })} placeholder="Shehar ya area" />
          </Field>
        </Drawer>
      )}

      {open && (
        <Drawer
          title={displayName(open, tab)}
          subtitle={[areaOf(open), str(open.plan).trim()].filter(Boolean).join(" · ") || undefined}
          onClose={() => setOpenId(null)}
          footer={
            <>
              <Btn tone={isBlocked(open) ? "ok" : "no"} disabled={!uuidOk || busy === "block"} onClick={toggleBlock}>
                {isBlocked(open) ? "Unblock" : "Block"}
              </Btn>
              <Btn tone="orange" disabled={!uuidOk || busy === "note"} onClick={saveNote}>Note save</Btn>
            </>
          }
        >
          {banner && <Banner tone={banner.tone}>{banner.text}</Banner>}
          {!uuidOk && <Banner tone="bad">Is row par user_id nahi, block aur note save nahi ho sakte.</Banner>}
          <div className="mb-3">
            <Pill tone={statusTone(open)}>{statusLabel(open)}</Pill>
          </div>
          <Line label="Naam" value={displayName(open, tab)} />
          {str(open.owner_name).trim() && str(open.owner_name).trim() !== displayName(open, tab) && (
            <Line label="Malik" value={looksPhone(str(open.owner_name)) ? maskPhone(str(open.owner_name)) : str(open.owner_name)} />
          )}
          <Line label="Mobile" value={phoneOf(open) || "—"} />
          <Line label="Email" value={emailOf(open) || "—"} />
          <Line label="Jagah" value={areaOf(open) || "—"} />
          <Line label="User ID" value={userId || "—"} />
          <Line label="Plan" value={str(open.plan).trim() || "—"} />
          <Line label="Status" value={statusLabel(open)} />
          {(kycOn.aadhaar || kycOn.pan || kycOn.gst) && (
            <>
              <p className="mb-1 mt-3 text-[12px] font-bold text-[#7b7a88]">KYC — poora number nahi</p>
              {kycOn.aadhaar && <Line label="Aadhaar" value={kycLabel(kycRaw(open, ["aadhaar", "aadhar"]))} />}
              {kycOn.pan && <Line label="PAN" value={kycLabel(kycRaw(open, ["pan"]))} />}
              {kycOn.gst && <Line label="GST" value={kycLabel(kycRaw(open, ["gst"]))} />}
            </>
          )}
          {orderN != null && <Line label="Orders" value={orderN.toLocaleString("en-IN")} />}
          <div className="mt-3">
            <Field label="Admin note">
              <TextArea value={note} onChange={(event) => setNote(event.target.value)} rows={4} />
            </Field>
          </div>
        </Drawer>
      )}
    </>
  );
}

function fmtCount(n: number) {
  return `(${n.toLocaleString("en-IN")})`;
}
