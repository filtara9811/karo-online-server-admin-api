import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, bool, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import {
  Banner,
  Btn,
  DeskTable,
  Drawer,
  Field,
  Kpi,
  KpiGrid,
  Panel,
  Pill,
  TextInput,
  inr,
} from "@/components/admin/console-ui";

type Row = Record<string, unknown>;
type Note = { tone: "ok" | "bad"; text: string };
type WalletKind = "coin" | "service";
type WalletDirection = "credit" | "debit";

const ORDER_KEYS = ["orders", "order_count", "orders_count", "total_orders"];
const SPEND_KEYS = ["spend", "total_spend", "spent", "total_spent", "spent_inr", "total_spent_inr", "lifetime_spent", "lifetime_spent_inr"];
const SOURCE_KEYS = ["source", "signup_source", "signup_method", "referral_source", "utm_source"];
const AREA_KEYS = ["area", "locality", "city", "address"];

function startOfWeek(now = new Date()) {
  const date = new Date(now);
  const day = date.getDay();
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - (day === 0 ? 6 : day - 1));
  return date.getTime();
}

function actionUserId(row: Row) {
  return str(row.user_id);
}

function customerName(row: Row) {
  return str(row.name).trim() || "बिना नाम";
}

function isBlocked(row: Row) {
  return bool(row.is_blocked);
}

function rawPhone(row: Row) {
  for (const key of ["phone", "mobile", "whatsapp"]) {
    const text = str(row[key]).trim();
    if (text) return text;
  }
  return "";
}

function maskPhone(raw: string) {
  let digits = raw.replace(/\D/g, "");
  if (digits.length > 10 && (digits.startsWith("91") || digits.startsWith("0"))) digits = digits.slice(-10);
  if (digits.length >= 7) return `${digits.slice(0, 2)}${"•".repeat(digits.length - 6)}${digits.slice(-4)}`;
  if (digits.length >= 3) return `${digits.slice(0, 1)}${"•".repeat(Math.max(2, digits.length - 1))}`;
  return "••••";
}

function ownedText(row: Row, keys: string[]) {
  let found = false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(row, key)) continue;
    found = true;
    const text = str(row[key]).trim();
    if (text) return { found: true, text };
  }
  return { found, text: "—" };
}

function ownedNumber(row: Row, keys: string[], money = false) {
  let found = false;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(row, key)) continue;
    found = true;
    const raw = row[key];
    if (raw == null || raw === "") continue;
    const n = Number(raw);
    if (!Number.isFinite(n)) return { found: true, text: str(raw) };
    return { found: true, text: money ? inr(n) : n.toLocaleString("en-IN") };
  }
  return { found, text: "—" };
}

function spendOf(row: Row) {
  const direct = ownedNumber(row, SPEND_KEYS, true);
  if (direct.text !== "—") return direct.text;
  if (!Object.prototype.hasOwnProperty.call(row, "lifetime_spent_paise")) return "—";
  if (row.lifetime_spent_paise == null || row.lifetime_spent_paise === "") return "—";
  const n = Number(row.lifetime_spent_paise);
  return Number.isFinite(n) ? inr(n / 100) : "—";
}

function areaOf(row: Row) {
  return ownedText(row, AREA_KEYS).text;
}

function createdTime(row: Row) {
  for (const key of ["created_at", "createdAt"]) {
    if (!Object.prototype.hasOwnProperty.call(row, key) || row[key] == null || row[key] === "") continue;
    const time = new Date(str(row[key])).getTime();
    if (Number.isFinite(time)) return time;
  }
  return null;
}

function statusPill(row: Row) {
  if (isBlocked(row)) return { label: "ब्लॉक", tone: "rj" as const };
  const status = str(row.status).trim();
  if (status && status.toLowerCase() !== "active") return { label: status, tone: "pd" as const };
  return { label: "सक्रिय", tone: "ok" as const };
}

export default function CustomersPage() {
  const qc = useQueryClient();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Note | null>(null);
  const [walletFor, setWalletFor] = useState<string | null>(null);
  const [kind, setKind] = useState<WalletKind>("coin");
  const [direction, setDirection] = useState<WalletDirection>("credit");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");

  const query = useQuery({
    queryKey: ["admin-customers"],
    queryFn: async () => asList(await apiFetch("/v1/admin/customers?limit=500")),
  });

  const rows = query.data ?? [];
  const kpis = useMemo(() => {
    const week = startOfWeek();
    const createdField = rows.some(
      (row) => Object.prototype.hasOwnProperty.call(row, "created_at") || Object.prototype.hasOwnProperty.call(row, "createdAt"),
    );
    const createdThisWeek = createdField
      ? rows.filter((row) => {
          const time = createdTime(row);
          return time != null && time >= week;
        }).length
      : null;
    return {
      total: rows.length,
      blocked: rows.filter(isBlocked).length,
      withPhone: rows.filter((row) => rawPhone(row).length > 0).length,
      createdThisWeek,
    };
  }, [rows]);

  const walletRow = rows.find((row) => actionUserId(row) === walletFor) ?? null;

  function openWallet(row: Row) {
    const id = actionUserId(row);
    if (!id) {
      setBanner({ tone: "bad", text: "इस पंक्ति पर user_id नहीं है" });
      return;
    }
    setWalletFor(id);
    setKind("coin");
    setDirection("credit");
    setAmount("");
    setReason("");
    setBanner(null);
  }

  async function run(confirmMsg: string | null, task: () => Promise<void>, ok: string) {
    if (lock.current) return;
    lock.current = true;
    try {
      if (confirmMsg && !window.confirm(confirmMsg)) return;
      setBusy(true);
      setBanner(null);
      await task();
      setBanner({ tone: "ok", text: ok });
      await qc.invalidateQueries({ queryKey: ["admin-customers"] });
    } catch (e: unknown) {
      setBanner({ tone: "bad", text: e instanceof Error ? e.message : "काम नहीं हुआ" });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <div>
      <h2 style={{ margin: "0 0 12px", fontSize: 22 }}>ग्राहक</h2>
      {query.isError && (
        <div style={{ marginBottom: 12 }}>
          <ErrorBanner
            message={query.error instanceof Error ? query.error.message : "ग्राहक लोड नहीं हुए"}
            onRetry={() => query.refetch()}
          />
        </div>
      )}
      {banner && !walletRow && <Banner tone={banner.tone}>{banner.text}</Banner>}
      <KpiGrid>
        <Kpi label="कुल ग्राहक" value={query.isLoading ? "…" : kpis.total.toLocaleString("en-IN")} hint="लोड की गई सूची" />
        <Kpi
          label="ब्लॉक"
          value={query.isLoading ? "…" : kpis.blocked.toLocaleString("en-IN")}
          hint={kpis.blocked ? "रोके हुए" : "कोई ब्लॉक नहीं"}
          hintTone={kpis.blocked ? "down" : "up"}
        />
        <Kpi label="फ़ोन वाला" value={query.isLoading ? "…" : kpis.withPhone.toLocaleString("en-IN")} hint="नंबर दर्ज है" />
        <Kpi
          label="इस हफ़्ते"
          value={query.isLoading ? "…" : kpis.createdThisWeek == null ? "—" : kpis.createdThisWeek.toLocaleString("en-IN")}
          hint={kpis.createdThisWeek == null ? "तारीख नहीं मिली" : "सोमवार से"}
        />
      </KpiGrid>
      <div style={{ height: 12 }} />
      {query.isLoading ? (
        <div className="ko-empty">लोड हो रहा है…</div>
      ) : (
        <Panel title="ग्राहक सूची" aside={<span>{rows.length.toLocaleString("en-IN")}</span>}>
          <DeskTable
            rows={rows}
            rowKey={(row, index) => actionUserId(row) || str(row.id, String(index))}
            empty="अभी कोई ग्राहक नहीं है"
            columns={[
              { key: "name", label: "नाम", render: (row) => <b>{customerName(row)}</b> },
              { key: "phone", label: "फ़ोन", render: (row) => (rawPhone(row) ? maskPhone(rawPhone(row)) : "—") },
              {
                key: "area",
                label: "इलाका",
                render: (row) => (
                  <span style={{ display: "inline-block", maxWidth: 220, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {areaOf(row)}
                  </span>
                ),
              },
              { key: "orders", label: "ऑर्डर", render: (row) => ownedNumber(row, ORDER_KEYS).text },
              { key: "spend", label: "खर्च", render: (row) => spendOf(row) },
              { key: "source", label: "स्रोत", render: (row) => ownedText(row, SOURCE_KEYS).text },
              {
                key: "status",
                label: "स्थिति",
                render: (row) => {
                  const pill = statusPill(row);
                  return <Pill tone={pill.tone}>{pill.label}</Pill>;
                },
              },
              {
                key: "action",
                label: "कार्रवाई",
                render: (row) => {
                  const blocked = isBlocked(row);
                  return (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <Btn tone="dark" disabled={busy || !actionUserId(row)} onClick={() => openWallet(row)}>
                        वॉलेट
                      </Btn>
                      <Btn
                        tone={blocked ? "ghost" : "no"}
                        disabled={busy || !actionUserId(row)}
                        onClick={() => {
                          const id = actionUserId(row);
                          if (!id) {
                            setBanner({ tone: "bad", text: "इस पंक्ति पर user_id नहीं है" });
                            return;
                          }
                          const next = !blocked;
                          void run(
                            next ? "क्या इस ग्राहक को ब्लॉक करना है?" : "क्या इस ग्राहक को अनब्लॉक करना है?",
                            async () => {
                              await apiFetch(`/v1/admin/users/${id}/block`, {
                                method: "POST",
                                body: JSON.stringify({ blocked: next }),
                              });
                            },
                            next ? "ग्राहक ब्लॉक हुआ" : "ग्राहक अनब्लॉक हुआ",
                          );
                        }}
                      >
                        {blocked ? "अनब्लॉक" : "ब्लॉक"}
                      </Btn>
                    </div>
                  );
                },
              },
            ]}
          />
        </Panel>
      )}
      {walletRow && (
        <Drawer title="वॉलेट" subtitle={customerName(walletRow)} onClose={() => setWalletFor(null)}>
          {banner && <Banner tone={banner.tone}>{banner.text}</Banner>}
          <Field label="किसम">
            <select className="ko-in" value={kind} onChange={(e) => setKind(e.target.value as WalletKind)}>
              <option value="coin">सिक्का</option>
              <option value="service">सर्विस</option>
            </select>
          </Field>
          <Field label="दिशा">
            <select className="ko-in" value={direction} onChange={(e) => setDirection(e.target.value as WalletDirection)}>
              <option value="credit">जमा</option>
              <option value="debit">कटाई</option>
            </select>
          </Field>
          <Field label="राशि">
            <TextInput inputMode="numeric" value={amount} autoComplete="off" onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Field label="कारण">
            <TextInput maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Btn
            tone="orange"
            disabled={busy}
            onClick={() => {
              const id = actionUserId(walletRow);
              if (!id) return;
              const n = Number(amount.trim());
              if (!Number.isInteger(n) || n <= 0 || n > 10_000_000) {
                setBanner({ tone: "bad", text: "राशि पूरा धनात्मक अंक हो (1 से 10000000)" });
                return;
              }
              if (!reason.trim()) {
                setBanner({ tone: "bad", text: "कारण लिखें" });
                return;
              }
              void run(null, async () => {
                await apiFetch(`/v1/admin/users/${id}/wallet`, {
                  method: "POST",
                  body: JSON.stringify({ kind, direction, amount: n, reason: reason.trim() }),
                });
                setWalletFor(null);
              }, "वॉलेट अपडेट हो गया");
            }}
          >
            वॉलेट अपडेट करें
          </Btn>
        </Drawer>
      )}
    </div>
  );
}
