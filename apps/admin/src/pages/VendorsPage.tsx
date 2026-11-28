import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, bool, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import {
  Banner,
  Btn,
  Chip,
  Chips,
  DeskTable,
  Drawer,
  Field,
  Pill,
  TextArea,
  TextInput,
  inr,
} from "@/components/admin/console-ui";

type Row = Record<string, unknown>;
type Tone = "ok" | "pd" | "rj" | "su" | "bl";
type Tab = "pending" | "active" | "suspended" | "rejected" | "all";
type Note = { tone: "ok" | "bad"; text: string };
type CoinsResult = { vendor_id: string; business_name: string | null; coins_left: number };

const ORDER_KEYS = ["orders", "order_count", "orders_count", "total_orders"];
const GMV_KEYS = ["gmv", "gmv_inr", "total_gmv", "gross_merchandise_value"];
const CAT_KEYS = ["trade", "deals_in", "category", "category_name", "vendor_type"];
const AREA_KEYS = ["area", "locality", "city", "address"];
const WHO_NAME_KEYS = [
  "onboarded_by_name",
  "added_by_name",
  "staff_name",
  "onboarded_by_staff_name",
  "created_by_name",
  "assigned_to_name",
  "onboarded_by",
  "added_by",
];
const WHO_ID_KEYS = ["onboarded_by_staff_id", "assigned_to", "created_by"];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function statusOf(row: Row) {
  return str(row.status).trim().toLowerCase();
}

function isBlocked(row: Row) {
  return bool(row.is_blocked) || statusOf(row) === "blocked";
}

function isRejected(row: Row) {
  return statusOf(row) === "rejected";
}

function isSuspended(row: Row) {
  return statusOf(row) === "suspended" || isBlocked(row);
}

function isActive(row: Row) {
  return bool(row.verified) && !isBlocked(row);
}

function isPending(row: Row) {
  return !bool(row.verified) && !isBlocked(row) && !isRejected(row);
}

function vendorPill(row: Row): { label: string; tone: Tone } {
  if (isRejected(row)) return { label: "अस्वीकृत", tone: "rj" };
  if (isSuspended(row)) return { label: "निलंबित", tone: "su" };
  if (isActive(row)) return { label: "सक्रिय", tone: "ok" };
  return { label: "लंबित", tone: "pd" };
}

function rowKey(row: Row) {
  return str(row.user_id || row.id);
}

function actionUserId(row: Row) {
  return str(row.user_id);
}

function shopName(row: Row) {
  return str(row.business_name || row.owner_name).trim() || "बिना नाम";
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

function parseMaybe(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (!text.startsWith("{") && !text.startsWith("[")) return value;
  try {
    return JSON.parse(text);
  } catch {
    return value;
  }
}

function areaOf(row: Row) {
  const direct = ownedText(row, AREA_KEYS);
  if (direct.text !== "—") return direct.text;
  const bag = parseMaybe(row.business_addresses);
  const items = Array.isArray(bag) ? bag : bag && typeof bag === "object" ? [bag] : [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const text = ownedText(item as Row, AREA_KEYS).text;
    if (text !== "—") return text;
  }
  return "";
}

function whoAdded(row: Row) {
  const named = ownedText(row, WHO_NAME_KEYS);
  if (named.text !== "—") return UUID_RE.test(named.text) ? `स्टाफ …${named.text.slice(-4)}` : named.text;
  const id = ownedText(row, WHO_ID_KEYS);
  if (id.text !== "—") return UUID_RE.test(id.text) ? `स्टाफ …${id.text.slice(-4)}` : id.text;
  return "—";
}

function docInfo(row: Row, numbers: string[], urls: string[]) {
  let number = "";
  for (const key of numbers) {
    const text = str(row[key]).trim();
    if (text && !/^https?:/i.test(text)) {
      number = text.replace(/\s+/g, "");
      break;
    }
  }
  const file =
    urls.some((key) => str(row[key]).trim().length > 0) ||
    numbers.some((key) => /^https?:/i.test(str(row[key]).trim()));
  if (number) {
    const tail = number.slice(-4);
    return { present: true, drawer: number.length <= 4 ? tail : `••••${tail}` };
  }
  if (file) return { present: true, drawer: "फ़ाइल सेव है" };
  return { present: false, drawer: "—" };
}

function csvCell(value: unknown) {
  let text = value == null ? "" : String(value);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function downloadCsv(filename: string, headers: string[], lines: string[][]) {
  const body = [headers, ...lines].map((line) => line.map(csvCell).join(",")).join("\n");
  const blob = new Blob(["\uFEFF" + body], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function VendorCoinsForm({ userId, name }: { userId: string; name: string }) {
  const [coins, setCoins] = useState("");
  const [note, setNote] = useState("");
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [okMsg, setOkMsg] = useState<string | null>(null);

  const save = async () => {
    const n = Number(coins);
    if (!Number.isInteger(n) || n === 0 || Math.abs(n) > 100000) {
      setErr("पूरा अंक लिखें (शून्य नहीं, ±100000 तक)");
      setOkMsg(null);
      return;
    }
    setSaving(true);
    setErr(null);
    setOkMsg(null);
    try {
      const body: { coins: number; note?: string } = { coins: n };
      const trimmed = note.trim();
      if (trimmed) body.note = trimmed;
      const result = await apiFetch<CoinsResult>(`/v1/admin/vendors/${userId}/coins`, {
        method: "POST",
        body: JSON.stringify(body),
      });
      const left = Number(result?.coins_left);
      setOkMsg(
        Number.isFinite(left)
          ? `${n > 0 ? "जोड़े" : "काटे"} ${Math.abs(n)} · अब ${left} सिक्के`
          : "सिक्के अपडेट हो गए",
      );
      setCoins("");
      setNote("");
    } catch (e: unknown) {
      setErr(e instanceof Error ? e.message : "सेव नहीं हुआ");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={{ marginTop: 16, paddingTop: 12, borderTop: "1px solid #F1F1F5" }}>
      <b style={{ display: "block", marginBottom: 8 }}>LeadX सिक्के · {name}</b>
      {err && <Banner tone="bad">{err}</Banner>}
      {okMsg && <Banner tone="ok">{okMsg}</Banner>}
      <Field label="सिक्के (− काटने के लिए)">
        <TextInput
          type="number"
          step={1}
          min={-100000}
          max={100000}
          value={coins}
          placeholder="50 या -10"
          onChange={(e) => setCoins(e.target.value)}
        />
      </Field>
      <Field label="नोट (वैकल्पिक)">
        <TextInput maxLength={200} value={note} placeholder="एडमिन समायोजन" onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Btn tone="orange" onClick={save} disabled={saving}>
        {saving ? "सेव हो रहा है…" : "सिक्के सेव करें"}
      </Btn>
    </div>
  );
}

function photoUrls(row: Row) {
  const urls: string[] = [];
  for (const key of ["image_url", "cover_url", "avatar_url", "shop_photo", "photo_url"]) {
    const value = str(row[key]);
    if (value.startsWith("https://") || value.startsWith("http://")) urls.push(value);
  }
  const gallery = row.gallery_urls ?? row.photos;
  if (Array.isArray(gallery)) {
    for (const item of gallery) {
      const value = str(item);
      if (value.startsWith("https://") || value.startsWith("http://")) urls.push(value);
    }
  }
  return [...new Set(urls)].slice(0, 6);
}

function ShopPhotos({ row }: { row: Row }) {
  const urls = photoUrls(row);
  const slug = str(row.slug || row.id);
  const site = String(import.meta.env.VITE_PUBLIC_SITE_URL ?? "").replace(/\/$/, "");
  return (
    <div style={{ marginTop: 10 }}>
      {urls.length > 0 && (
        <div style={{ display: "flex", gap: 8, overflowX: "auto", marginBottom: 8 }}>
          {urls.map((url) => (
            <img key={url} src={url} alt="" style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 10 }} />
          ))}
        </div>
      )}
      {site && slug && (
        <a href={`${site}/s/${encodeURIComponent(slug)}`} target="_blank" rel="noreferrer">
          Vendor page kholein
        </a>
      )}
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 12, padding: "7px 0", borderBottom: "1px solid #F1F1F5", fontSize: 13 }}>
      <span style={{ color: "#7b7a88", fontWeight: 700 }}>{label}</span>
      <b style={{ textAlign: "right" }}>{value}</b>
    </div>
  );
}

export default function VendorsPage() {
  const qc = useQueryClient();
  const lock = useRef(false);
  const [tab, setTab] = useState<Tab>("all");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Note | null>(null);

  const query = useQuery({
    queryKey: ["admin-vendors"],
    queryFn: async () => asList(await apiFetch("/v1/admin/vendors?limit=500")),
  });

  const counts = useMemo(() => {
    const rows = query.data ?? [];
    return {
      pending: rows.filter(isPending).length,
      active: rows.filter(isActive).length,
      suspended: rows.filter(isSuspended).length,
      rejected: rows.filter(isRejected).length,
      all: rows.length,
    };
  }, [query.data]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (query.data ?? []).filter((row) => {
      if (tab === "pending" && !isPending(row)) return false;
      if (tab === "active" && !isActive(row)) return false;
      if (tab === "suspended" && !isSuspended(row)) return false;
      if (tab === "rejected" && !isRejected(row)) return false;
      if (!needle) return true;
      return [row.business_name, row.owner_name, areaOf(row), row.user_id, row.id]
        .map((value) => str(value).toLowerCase())
        .some((value) => value.includes(needle));
    });
  }, [query.data, q, tab]);

  const open = (query.data ?? []).find((row) => rowKey(row) === openId) ?? null;

  async function act(confirmMsg: string | null, task: () => Promise<void>, ok: string) {
    if (lock.current) return;
    lock.current = true;
    try {
      if (confirmMsg && !window.confirm(confirmMsg)) return;
      setBusy(true);
      setBanner(null);
      await task();
      setBanner({ tone: "ok", text: ok });
      await qc.invalidateQueries({ queryKey: ["admin-vendors"] });
    } catch (e: unknown) {
      setBanner({ tone: "bad", text: e instanceof Error ? e.message : "काम नहीं हुआ" });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  function requireUser(row: Row) {
    const id = actionUserId(row);
    if (!id) {
      setBanner({ tone: "bad", text: "इस पंक्ति पर user_id नहीं है" });
      return "";
    }
    return id;
  }

  function exportCsv() {
    const headers = ["दुकान", "मालिक", "user_id", "श्रेणी", "इलाका", "स्थिति", "आधार", "पैन", "GST", "प्लान", "ऑर्डर", "GMV", "किसने जोड़ा"];
    const lines = filtered.map((row) => {
      const aadhaar = docInfo(row, ["aadhaar", "aadhaar_number", "aadhaar_no"], ["kyc_aadhaar_url", "aadhaar_url"]);
      const pan = docInfo(row, ["pan", "pan_number"], ["kyc_pan_url", "pan_url"]);
      const gst = docInfo(row, ["gst", "gstin", "gst_number"], ["kyc_gst_url", "gst_url"]);
      const orders = ownedNumber(row, ORDER_KEYS).text;
      const gmv = ownedNumber(row, GMV_KEYS, true).text;
      return [
        shopName(row),
        str(row.owner_name),
        actionUserId(row),
        ownedText(row, CAT_KEYS).text === "—" ? "" : ownedText(row, CAT_KEYS).text,
        areaOf(row),
        vendorPill(row).label,
        aadhaar.present ? "हाँ" : "नहीं",
        pan.present ? "हाँ" : "नहीं",
        gst.present ? "हाँ" : "नहीं",
        ownedText(row, ["plan"]).text === "—" ? "" : ownedText(row, ["plan"]).text,
        orders === "—" ? "" : orders,
        gmv === "—" ? "" : gmv,
        whoAdded(row) === "—" ? "" : whoAdded(row),
      ];
    });
    downloadCsv("vendors.csv", headers, lines);
  }

  const countText = (n: number) => (query.isLoading ? "…" : n.toLocaleString("en-IN"));

  return (
    <div>
      <h2 style={{ margin: "0 0 12px", fontSize: 22 }}>विक्रेता</h2>
      {query.isError && (
        <div style={{ marginBottom: 12 }}>
          <ErrorBanner
            message={query.error instanceof Error ? query.error.message : "विक्रेता लोड नहीं हुए"}
            onRetry={() => query.refetch()}
          />
        </div>
      )}
      {banner && !open && <Banner tone={banner.tone}>{banner.text}</Banner>}
      <Chips>
        <Chip on={tab === "pending"} onClick={() => setTab("pending")}>लंबित ({countText(counts.pending)})</Chip>
        <Chip on={tab === "active"} onClick={() => setTab("active")}>सक्रिय ({countText(counts.active)})</Chip>
        <Chip on={tab === "suspended"} onClick={() => setTab("suspended")}>निलंबित ({countText(counts.suspended)})</Chip>
        <Chip on={tab === "rejected"} onClick={() => setTab("rejected")}>अस्वीकृत ({countText(counts.rejected)})</Chip>
        <Chip on={tab === "all"} onClick={() => setTab("all")}>सब ({countText(counts.all)})</Chip>
      </Chips>
      <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
        <TextInput
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="दुकान, मालिक, इलाका या आईडी"
          autoComplete="off"
          style={{ flex: 1, minWidth: 220 }}
        />
        <Btn onClick={exportCsv} disabled={!filtered.length}>CSV</Btn>
      </div>
      {query.isLoading ? (
        <div className="ko-empty">लोड हो रहा है…</div>
      ) : (
        <DeskTable
          rows={filtered}
          rowKey={(row, index) => rowKey(row) || String(index)}
          empty={(query.data?.length ?? 0) === 0 ? "अभी कोई विक्रेता नहीं है" : "इस फ़िल्टर में कोई दुकान नहीं है"}
          columns={[
            {
              key: "shop",
              label: "दुकान",
              render: (row) => {
                const name = shopName(row);
                const owner = str(row.owner_name).trim();
                const category = ownedText(row, CAT_KEYS).text;
                const area = areaOf(row) || "—";
                return (
                  <div>
                    <b>{name}</b>
                    {owner && owner !== name ? <div style={{ fontSize: 12, color: "#7b7a88", fontWeight: 700 }}>{owner}</div> : null}
                    <div style={{ fontSize: 12, color: "#7b7a88", fontWeight: 600, wordBreak: "break-all" }}>{str(row.user_id || row.id) || "—"}</div>
                    <div style={{ fontSize: 12, color: "#5b5a68", maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {category === "—" ? area : `${category} · ${area}`}
                    </div>
                  </div>
                );
              },
            },
            {
              key: "status",
              label: "स्थिति",
              render: (row) => {
                const pill = vendorPill(row);
                return <Pill tone={pill.tone}>{pill.label}</Pill>;
              },
            },
            {
              key: "kyc",
              label: "KYC",
              render: (row) => {
                const aadhaar = docInfo(row, ["aadhaar", "aadhaar_number", "aadhaar_no"], ["kyc_aadhaar_url", "aadhaar_url"]);
                const pan = docInfo(row, ["pan", "pan_number"], ["kyc_pan_url", "pan_url"]);
                const gst = docInfo(row, ["gst", "gstin", "gst_number"], ["kyc_gst_url", "gst_url"]);
                return (
                  <span style={{ fontWeight: 800, whiteSpace: "nowrap" }}>
                    आधार {aadhaar.present ? "✓" : "—"} · पैन {pan.present ? "✓" : "—"} · GST {gst.present ? "✓" : "—"}
                  </span>
                );
              },
            },
            { key: "plan", label: "प्लान", render: (row) => ownedText(row, ["plan"]).text },
            { key: "orders", label: "ऑर्डर", render: (row) => ownedNumber(row, ORDER_KEYS).text },
            { key: "gmv", label: "GMV", render: (row) => ownedNumber(row, GMV_KEYS, true).text },
            { key: "who", label: "किसने जोड़ा", render: (row) => whoAdded(row) },
            {
              key: "action",
              label: "कार्रवाई",
              render: (row) =>
                isPending(row) ? (
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <Btn
                      tone="ok"
                      disabled={busy || !actionUserId(row)}
                      onClick={() => {
                        const id = requireUser(row);
                        if (!id) return;
                        void act(null, async () => {
                          await apiFetch(`/v1/admin/vendors/${id}/approval`, {
                            method: "POST",
                            body: JSON.stringify({ approved: true }),
                          });
                        }, "दुकान मंजूर हुई");
                      }}
                    >
                      Approve
                    </Btn>
                    <Btn
                      tone="no"
                      disabled={busy || !actionUserId(row)}
                      onClick={() => {
                        const id = requireUser(row);
                        if (!id) return;
                        void act("क्या इस दुकान को अस्वीकार करना है?", async () => {
                          await apiFetch(`/v1/admin/vendors/${id}/approval`, {
                            method: "POST",
                            body: JSON.stringify({ approved: false }),
                          });
                          await apiFetch(`/v1/admin/users/${id}/vendor`, {
                            method: "PATCH",
                            body: JSON.stringify({ status: "rejected" }),
                          });
                        }, "दुकान अस्वीकृत हुई");
                      }}
                    >
                      Reject
                    </Btn>
                  </div>
                ) : (
                  <Btn
                    disabled={!rowKey(row)}
                    onClick={() => {
                      setOpenId(rowKey(row));
                      setNote(str(row.admin_notes));
                      setBanner(null);
                    }}
                  >
                    Dekhein
                  </Btn>
                ),
            },
          ]}
        />
      )}
      {open && (
        <Drawer
          title={shopName(open)}
          subtitle={actionUserId(open) || "user_id नहीं है"}
          onClose={() => setOpenId(null)}
          footer={
            isSuspended(open) || isRejected(open) ? (
              <Btn
                tone="ok"
                disabled={busy || !actionUserId(open)}
                onClick={() => {
                  const id = requireUser(open);
                  if (!id) return;
                  void act(null, async () => {
                    await apiFetch(`/v1/admin/vendors/${id}/approval`, {
                      method: "POST",
                      body: JSON.stringify({ approved: true }),
                    });
                    await apiFetch(`/v1/admin/users/${id}/vendor`, {
                      method: "PATCH",
                      body: JSON.stringify({ is_blocked: false }),
                    });
                  }, "दुकान सक्रिय हुई");
                }}
              >
                सक्रिय करें
              </Btn>
            ) : (
              <Btn
                tone="no"
                disabled={busy || !actionUserId(open)}
                onClick={() => {
                  const id = requireUser(open);
                  if (!id) return;
                  void act("क्या इस दुकान को निलंबित करना है?", async () => {
                    await apiFetch(`/v1/admin/users/${id}/vendor`, {
                      method: "PATCH",
                      body: JSON.stringify({ status: "suspended", is_blocked: true }),
                    });
                  }, "दुकान निलंबित हुई");
                }}
              >
                निलंबित करें
              </Btn>
            )
          }
        >
          {banner && <Banner tone={banner.tone}>{banner.text}</Banner>}
          <Fact label="श्रेणी" value={ownedText(open, CAT_KEYS).text} />
          <Fact label="इलाका" value={areaOf(open) || "—"} />
          <Fact label="ऑर्डर" value={ownedNumber(open, ORDER_KEYS).text} />
          <Fact label="GMV" value={ownedNumber(open, GMV_KEYS, true).text} />
          {ownedNumber(open, ["rating", "rating_avg", "avg_rating"]).found &&
            ownedNumber(open, ["rating", "rating_avg", "avg_rating"]).text !== "—" && (
              <Fact
                label="रेटिंग"
                value={
                  ownedNumber(open, ["rating_count"]).text !== "—"
                    ? `${ownedNumber(open, ["rating", "rating_avg", "avg_rating"]).text} (${ownedNumber(open, ["rating_count"]).text})`
                    : ownedNumber(open, ["rating", "rating_avg", "avg_rating"]).text
                }
              />
            )}
          <Fact label="किसने जोड़ा" value={whoAdded(open)} />
          <ShopPhotos row={open} />
          <Fact label="फ़ोन" value={str(open.phone).trim() || "—"} />
          <Fact label="व्हाट्सऐप" value={str(open.whatsapp).trim() || "—"} />
          <Fact label="आधार" value={docInfo(open, ["aadhaar", "aadhaar_number", "aadhaar_no"], ["kyc_aadhaar_url", "aadhaar_url"]).drawer} />
          <Fact label="पैन" value={docInfo(open, ["pan", "pan_number"], ["kyc_pan_url", "pan_url"]).drawer} />
          <Fact label="GST" value={docInfo(open, ["gst", "gstin", "gst_number"], ["kyc_gst_url", "gst_url"]).drawer} />
          <div style={{ marginTop: 12 }}>
            <Field label="एडमिन नोट">
              <TextArea rows={4} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
            <Btn
              tone="dark"
              disabled={busy || !actionUserId(open)}
              onClick={() => {
                const id = requireUser(open);
                if (!id) return;
                void act(null, async () => {
                  await apiFetch(`/v1/admin/users/${id}/vendor`, {
                    method: "PATCH",
                    body: JSON.stringify({ admin_notes: note.trim() || null }),
                  });
                }, "नोट सेव हुआ");
              }}
            >
              नोट सेव करें
            </Btn>
          </div>
          {actionUserId(open) ? <VendorCoinsForm key={actionUserId(open)} userId={actionUserId(open)} name={shopName(open)} /> : null}
        </Drawer>
      )}
    </div>
  );
}
