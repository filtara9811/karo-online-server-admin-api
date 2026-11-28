import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, bool, num, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import {
  Banner,
  Btn,
  Chip,
  Chips,
  DeskTable,
  Field,
  Kpi,
  KpiGrid,
  Panel,
  Pill,
  TextInput,
  when,
} from "@/components/admin/console-ui";

type Tab = "studio" | "stock" | "staff" | "jodein" | "link";
type TableName = "qr_assets" | "qr_batches";

const TABS: { id: Tab; label: string }[] = [
  { id: "studio", label: "Studio" },
  { id: "stock", label: "Stock" },
  { id: "staff", label: "Staff" },
  { id: "jodein", label: "Jodein" },
  { id: "link", label: "Link" },
];

const COLORS = [
  { hex: "#1d1810", label: "Kaala" },
  { hex: "#EE6A0D", label: "Narangi" },
  { hex: "#1D4ED8", label: "Neela" },
  { hex: "#16A34A", label: "Hara" },
  { hex: "#F5D58A", label: "Sona" },
];

const COLOR_KEYS = ["color", "accent_color", "theme_color", "theme", "theme_key", "bg_color"];
const LINK_KEYS = ["vendor_id", "shop_id", "linked_vendor_id"] as const;
const SCAN_KEYS = ["scans", "scan_count", "scans_count"];
const HIDDEN = /^(id|created_at|updated_at)$/i;
const SECRET = /secret|password|token|api_key|private_key|credential/i;

const FIELD_LABEL: Record<string, string> = {
  name: "Naam",
  url: "Link",
  business_name: "Dukaan ka naam",
  shop_name: "Dukaan ka naam",
  title: "Title",
  batch_code: "Batch code",
  code: "Code",
  serial: "Serial",
  quantity: "Kitne",
  size_preset: "Size",
  size: "Size",
  product: "Product",
  product_name: "Product",
  notes: "Note",
  note: "Note",
  status: "Status",
  area: "Area",
  awb: "AWB",
};

function isPlain(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function editableKeys(row: Record<string, unknown>): string[] {
  return Object.keys(row).filter((key) => {
    if (HIDDEN.test(key) || SECRET.test(key) || key === "metadata") return false;
    const value = row[key];
    if (value == null) return true;
    const kind = typeof value;
    return kind === "string" || kind === "number" || kind === "boolean";
  });
}

function fieldKind(sample: Record<string, unknown> | null, key: string): "bool" | "number" | "text" {
  const value = sample?.[key];
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number") return "number";
  return "text";
}

function ink(hex: string) {
  const h = hex.replace("#", "");
  if (h.length !== 6) return "#fff";
  const r = Number.parseInt(h.slice(0, 2), 16);
  const g = Number.parseInt(h.slice(2, 4), 16);
  const b = Number.parseInt(h.slice(4, 6), 16);
  if (![r, g, b].every((n) => Number.isFinite(n))) return "#fff";
  return (r * 299 + g * 587 + b * 114) / 1000 > 160 ? "#1d1810" : "#fff";
}

function linkKeyOf(row: Record<string, unknown>, rows: Record<string, unknown>[]): (typeof LINK_KEYS)[number] | null {
  for (const key of LINK_KEYS) {
    if (key in row || rows.some((item) => key in item)) return key;
  }
  return null;
}

function hasLink(row: Record<string, unknown>, rows: Record<string, unknown>[]) {
  const key = linkKeyOf(row, rows);
  return key != null && str(row[key]).trim().length > 0;
}

function assetBucket(row: Record<string, unknown>, rows: Record<string, unknown>[]): "office" | "staff" | "mapped" | "other" {
  const status = str(row.status).toLowerCase();
  const staffLinked = ["staff_id", "assigned_to_user_id", "assigned_to"].some((key) => key in row && str(row[key]).trim());
  if (["mapped", "assigned", "linked"].includes(status) || hasLink(row, rows)) return "mapped";
  if (["staff", "with_staff", "issued"].includes(status) || staffLinked) return "staff";
  if (["new", "pending", "requested", "unlinked", "office", ""].includes(status) || !("status" in row)) return "office";
  return "other";
}

function statusTone(status: string): "ok" | "pd" | "rj" | "su" | "bl" {
  const s = status.toLowerCase();
  if (["mapped", "linked", "assigned", "delivered", "shipped", "sent", "active"].includes(s)) return "ok";
  if (["new", "pending", "requested", "printing", "unlinked", "office"].includes(s)) return "pd";
  if (["disabled", "rejected", "bad", "cancelled", "canceled"].includes(s)) return "rj";
  if (["staff", "with_staff", "issued"].includes(s)) return "bl";
  return "su";
}

function statusLabel(status: string) {
  const map: Record<string, string> = {
    new: "Naya",
    pending: "Pending",
    requested: "Manga gaya",
    unlinked: "Office",
    office: "Office",
    printing: "Chhap raha",
    shipped: "Bhej diya",
    delivered: "Pahunch gaya",
    sent: "Bhej diya",
    staff: "Staff ke paas",
    with_staff: "Staff ke paas",
    issued: "Staff ke paas",
    mapped: "Dukaan par",
    assigned: "Dukaan par",
    linked: "Dukaan par",
    disabled: "Band",
  };
  return map[status.toLowerCase()] || status || "—";
}

function labelFor(key: string) {
  return FIELD_LABEL[key] ?? key;
}

function projectName(row: Record<string, unknown>) {
  return str(row.name || row.business_name || row.title, "—");
}

function projectTarget(row: Record<string, unknown>) {
  for (const key of ["target", "target_url", "destination", "landing_url", "url"]) {
    if (key in row && str(row[key]).trim()) return str(row[key]).trim();
  }
  return "—";
}

function vendorLabel(row: Record<string, unknown>) {
  return str(row.business_name || row.owner_name || row.name, "Vendor");
}

export default function StickerDesk() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("studio");
  const [table, setTable] = useState<TableName>("qr_assets");
  const [values, setValues] = useState<Record<string, string>>({});
  const [color, setColor] = useState(COLORS[1].hex);
  const [staffId, setStaffId] = useState("");
  const [count, setCount] = useState("10");
  const [vendorPick, setVendorPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const assetsQ = useQuery({
    queryKey: ["admin-table", "qr_assets"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/qr_assets")),
  });
  const batchesQ = useQuery({
    queryKey: ["admin-table", "qr_batches"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/qr_batches")),
  });
  const staffQ = useQuery({
    queryKey: ["admin-staff"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff")),
  });
  const requestsQ = useQuery({
    queryKey: ["admin-staff-qr"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff/qr-requests")),
  });
  const vendorsQ = useQuery({
    queryKey: ["admin-vendors"],
    queryFn: async () => asList(await apiFetch("/v1/admin/vendors")),
  });
  const projectsQ = useQuery({
    queryKey: ["admin-table", "qr_projects"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/qr_projects")),
  });

  const assets = assetsQ.data ?? [];
  const batches = batchesQ.data ?? [];
  const sample = (table === "qr_assets" ? assets[0] : batches[0]) ?? null;
  const fields = sample ? editableKeys(sample) : table === "qr_assets" ? ["name", "url"] : ["name"];
  const colorKey = COLOR_KEYS.find((key) => fields.includes(key)) ?? null;
  const textFields = fields.filter((key) => key !== colorKey);
  const fieldKey = `${table}:${textFields.join("|")}:${colorKey ?? ""}`;
  const canMeta = Boolean(sample && "metadata" in sample && (sample.metadata == null || isPlain(sample.metadata)));

  useEffect(() => {
    setValues({});
  }, [fieldKey]);

  const scanTotal = useMemo(() => {
    const has = assets.some((row) => SCAN_KEYS.some((key) => key in row && row[key] != null));
    if (!has) return null;
    return assets.reduce((sum, row) => {
      for (const key of SCAN_KEYS) {
        if (key in row && row[key] != null) return sum + num(row[key]);
      }
      return sum;
    }, 0);
  }, [assets]);

  const office = assets.filter((row) => assetBucket(row, assets) === "office").length;
  const withStaff = assets.filter((row) => assetBucket(row, assets) === "staff").length;
  const mapped = assets.filter((row) => assetBucket(row, assets) === "mapped").length;
  const previewName = str(values.business_name || values.shop_name || values.name || values.title || values.batch_code);
  const linkKey = assets.length ? linkKeyOf(assets[0], assets) : null;
  const unlinked = assets.filter((row) => !hasLink(row, assets));

  const err = assetsQ.error || batchesQ.error || staffQ.error || requestsQ.error || vendorsQ.error || projectsQ.error;

  async function createRow() {
    setBusy("create");
    setNote(null);
    const body: Record<string, unknown> = {};
    try {
      for (const key of textFields) {
        const raw = values[key] ?? "";
        const kind = fieldKind(sample, key);
        if (kind === "bool") {
          body[key] = bool(raw);
          continue;
        }
        if (kind === "number") {
          if (!raw.trim()) continue;
          const n = Number(raw);
          if (!Number.isFinite(n)) {
            setNote({ tone: "bad", text: `${labelFor(key)} number hona chahiye` });
            setBusy("");
            return;
          }
          body[key] = n;
          continue;
        }
        if (raw.trim()) body[key] = raw.trim();
      }
      if (colorKey) body[colorKey] = color;
      else if (canMeta) body.metadata = { color };
      if (!Object.keys(body).length) {
        setNote({ tone: "bad", text: "Kam se kam ek field bharein" });
        setBusy("");
        return;
      }
      await apiFetch(`/v1/admin/table/${table}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      setValues({});
      setNote({ tone: "ok", text: table === "qr_assets" ? "Sticker row save ho gayi" : "Batch save ho gaya" });
      await qc.invalidateQueries({ queryKey: ["admin-table", table] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Save nahi hua" });
    } finally {
      setBusy("");
    }
  }

  async function issue() {
    const n = Math.floor(Number(count));
    if (!staffId) {
      setNote({ tone: "bad", text: "Staff chunein" });
      return;
    }
    if (!Number.isFinite(n) || n < 1 || n > 40) {
      setNote({ tone: "bad", text: "Kitne sticker, 1 se 40" });
      return;
    }
    setBusy("issue");
    setNote(null);
    try {
      const data = await apiFetch<{ codes?: string[] }>("/v1/admin/staff/qr-stock", {
        method: "POST",
        body: JSON.stringify({ staff_id: staffId, count: n }),
      });
      setNote({ tone: "ok", text: `${data.codes?.length ?? n} sticker staff ko de diye` });
      await qc.invalidateQueries({ queryKey: ["admin-staff-qr"] });
      await qc.invalidateQueries({ queryKey: ["admin-table", "qr_assets"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Sticker nahi diye" });
    } finally {
      setBusy("");
    }
  }

  async function linkAsset(row: Record<string, unknown>) {
    const id = str(row.id);
    const key = linkKeyOf(row, assets);
    const vendorId = vendorPick[id] ?? "";
    if (!id || !key) {
      setNote({ tone: "bad", text: "Is sticker par vendor ya dukaan ka field nahi hai — link nahi hua" });
      return;
    }
    if (!vendorId) {
      setNote({ tone: "bad", text: "Dukaan chunein" });
      return;
    }
    setBusy(id);
    setNote(null);
    try {
      await apiFetch("/v1/admin/table/qr_assets", {
        method: "PATCH",
        body: JSON.stringify({ id, [key]: vendorId }),
      });
      setNote({ tone: "ok", text: "Dukaan se jud gaya" });
      await qc.invalidateQueries({ queryKey: ["admin-table", "qr_assets"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Link nahi hua" });
    } finally {
      setBusy("");
    }
  }

  const staffName = (id: string) => str((staffQ.data ?? []).find((row) => str(row.id) === id)?.name, id || "—");

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {err && (
        <ErrorBanner
          message={err instanceof Error ? err.message : "Sticker desk load nahi hua"}
          onRetry={() => {
            void assetsQ.refetch();
            void batchesQ.refetch();
            void staffQ.refetch();
            void requestsQ.refetch();
            void vendorsQ.refetch();
            void projectsQ.refetch();
          }}
        />
      )}
      {note && <Banner tone={note.tone}>{note.text}</Banner>}
      <KpiGrid>
        <Kpi highlight label="Kul sticker" value={assets.length} />
        <Kpi label="Office (naye)" value={office} hint="abhi staff ke paas nahi" />
        <Kpi label="Staff ke paas" value={withStaff} />
        <Kpi label="Dukaan par" value={mapped} hint="map / assign" />
        {scanTotal != null && <Kpi label="Scan" value={scanTotal.toLocaleString("en-IN")} />}
      </KpiGrid>
      <Chips>
        {TABS.map((item) => (
          <Chip key={item.id} on={tab === item.id} onClick={() => setTab(item.id)}>
            {item.label}
          </Chip>
        ))}
      </Chips>

      {tab === "studio" && (
        <div className="ko-grid-2">
          <Panel title="Naya sticker / batch">
            <Chips>
              <Chip on={table === "qr_assets"} onClick={() => setTable("qr_assets")}>
                Sticker
              </Chip>
              <Chip on={table === "qr_batches"} onClick={() => setTable("qr_batches")}>
                Batch
              </Chip>
            </Chips>
            <p className="ko-note">
              {sample
                ? "Form us row ke fields se bani hai jo table me pehle se hai."
                : "Abhi koi row nahi — sirf woh field jo table accept karti hai."}
            </p>
            {textFields.map((key) => {
              const kind = fieldKind(sample, key);
              if (kind === "bool") {
                return (
                  <div className="ko-field" key={key}>
                    <span>{labelFor(key)}</span>
                    <Chip on={bool(values[key])} onClick={() => setValues({ ...values, [key]: bool(values[key]) ? "" : "true" })}>
                      {bool(values[key]) ? "On" : "Off"}
                    </Chip>
                  </div>
                );
              }
              return (
                <Field key={key} label={labelFor(key)}>
                  <TextInput
                    value={values[key] ?? ""}
                    inputMode={kind === "number" ? "numeric" : undefined}
                    placeholder={labelFor(key)}
                    onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                  />
                </Field>
              );
            })}
            <Field label="Rang">
              <select className="ko-in" value={color} onChange={(e) => setColor(e.target.value)}>
                {COLORS.map((item) => (
                  <option key={item.hex} value={item.hex}>
                    {item.label}
                  </option>
                ))}
              </select>
            </Field>
            {!colorKey && !canMeta && (
              <Banner>Rang sirf preview me hai — is table me color ya metadata field nahi hai.</Banner>
            )}
            {canMeta && !colorKey && <Banner>Rang metadata me save hoga.</Banner>}
            <Btn tone="orange" disabled={busy === "create"} onClick={() => void createRow()}>
              {busy === "create" ? "Save ho raha hai…" : "Banayein"}
            </Btn>
          </Panel>
          <Panel title="Live preview">
            <div
              style={{
                background: color,
                color: ink(color),
                borderRadius: 16,
                minHeight: 180,
                display: "grid",
                placeItems: "center",
                textAlign: "center",
                padding: 16,
              }}
            >
              <div>
                <b style={{ fontSize: 20 }}>{previewName || "Jo naam likhenge, yahan dikhega"}</b>
                <small style={{ display: "block", marginTop: 8, fontWeight: 700 }}>{color}</small>
              </div>
            </div>
          </Panel>
        </div>
      )}

      {tab === "stock" && (
        <Panel title="Stock">
          <DeskTable
            empty="Koi sticker nahi"
            rows={assets}
            rowKey={(row, index) => str(row.id, String(index))}
            columns={[
              {
                key: "name",
                label: "Naam",
                render: (row) => str(row.business_name || row.shop_name || row.name || row.code || row.batch_code, "Bina naam"),
              },
              {
                key: "status",
                label: "Status",
                render: (row) =>
                  "status" in row && str(row.status) ? (
                    <Pill tone={statusTone(str(row.status))}>{statusLabel(str(row.status))}</Pill>
                  ) : (
                    "—"
                  ),
              },
              ...("code" in (assets[0] ?? {})
                ? [{ key: "code", label: "Code", render: (row: Record<string, unknown>) => str(row.code, "—") }]
                : []),
              ...(["staff_id", "assigned_to_user_id"].some((key) => assets.some((row) => key in row))
                ? [
                    {
                      key: "staff",
                      label: "Staff",
                      render: (row: Record<string, unknown>) => {
                        const id = str(row.staff_id || row.assigned_to_user_id);
                        return id ? staffName(id) : "—";
                      },
                    },
                  ]
                : []),
            ]}
          />
        </Panel>
      )}

      {tab === "staff" && (
        <Panel title="Staff ko sticker dein">
          <Field label="Staff">
            <select className="ko-in" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
              <option value="">Staff chunein</option>
              {(staffQ.data ?? []).map((row) => (
                <option key={str(row.id)} value={str(row.id)}>
                  {str(row.name, "Staff")} · {str(row.zone || row.employee_code, "")}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Kitne (1–40)">
            <TextInput inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />
          </Field>
          <Btn tone="orange" disabled={busy === "issue"} onClick={() => void issue()}>
            {busy === "issue" ? "De rahe hain…" : "Sticker dein"}
          </Btn>
          <h4 style={{ marginTop: 16 }}>Mangne ki list</h4>
          <DeskTable
            empty="Koi request nahi"
            rows={requestsQ.data ?? []}
            rowKey={(row, index) => str(row.id, String(index))}
            columns={[
              { key: "staff_name", label: "Staff", render: (row) => str(row.staff_name, "Staff") },
              {
                key: "status",
                label: "Status",
                render: (row) => <Pill tone={statusTone(str(row.status, "pending"))}>{statusLabel(str(row.status, "pending"))}</Pill>,
              },
              { key: "created_at", label: "Kab", render: (row) => when(row.created_at) },
            ]}
          />
        </Panel>
      )}

      {tab === "jodein" && (
        <Panel title="Dukaan se jodein">
          {!assets.length && <Banner>Koi sticker nahi.</Banner>}
          {!!assets.length && !linkKey && (
            <Banner>Is sticker par vendor_id ya shop_id nahi hai — yahan se link nahi hoga.</Banner>
          )}
          {!!linkKey && (
            <DeskTable
              empty="Saare sticker kisi dukaan se jude hain"
              rows={unlinked}
              rowKey={(row, index) => str(row.id, String(index))}
              columns={[
                {
                  key: "name",
                  label: "Sticker",
                  render: (row) => str(row.name || row.code || row.business_name, str(row.id, "Sticker")),
                },
                {
                  key: "vendor",
                  label: "Dukaan",
                  render: (row) => (
                    <select
                      className="ko-in"
                      value={vendorPick[str(row.id)] ?? ""}
                      onChange={(e) => setVendorPick({ ...vendorPick, [str(row.id)]: e.target.value })}
                    >
                      <option value="">Dukaan chunein</option>
                      {(vendorsQ.data ?? []).map((vendor) => (
                        <option key={str(vendor.id)} value={str(vendor.id)}>
                          {vendorLabel(vendor)}
                        </option>
                      ))}
                    </select>
                  ),
                },
                {
                  key: "action",
                  label: "",
                  render: (row) => (
                    <Btn disabled={busy === str(row.id)} onClick={() => void linkAsset(row)}>
                      {busy === str(row.id) ? "Jud raha hai…" : "Jodein"}
                    </Btn>
                  ),
                },
              ]}
            />
          )}
        </Panel>
      )}

      {tab === "link" && (
        <Panel
          title="QR projects"
          aside={
            <Link to="/one-qr" style={{ fontWeight: 800, color: "#C2540A" }}>
              One QR kholein
            </Link>
          }
        >
          <DeskTable
            empty="Koi QR project nahi"
            rows={projectsQ.data ?? []}
            rowKey={(row, index) => str(row.id, String(index))}
            columns={[
              { key: "name", label: "Naam", render: (row) => projectName(row) },
              { key: "slug", label: "Slug", render: (row) => str(row.slug, "—") },
              { key: "target", label: "Target", render: (row) => projectTarget(row) },
            ]}
          />
        </Panel>
      )}
    </div>
  );
}
