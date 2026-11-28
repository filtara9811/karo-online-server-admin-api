import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, bool, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { Banner, Btn, DeskTable, Field, Kpi, KpiGrid, Panel, Pill, TextInput, when } from "@/components/admin/console-ui";

type Row = Record<string, unknown>;
type Note = { tone: "ok" | "bad"; text: string };

const RATE_FIELDS = [
  ["home_banner_per_day", "Home banner (per din)"],
  ["sponsored_listing_per_click", "Sponsored listing (per click)"],
  ["category_banner_per_day", "Category banner (per din)"],
  ["search_top_per_click", "Search top (per click)"],
  ["fullscreen_per_1000_views", "Full-screen (per 1000 views)"],
  ["splash_sponsor_per_week", "Splash sponsor (per hafta)"],
] as const;

const QUEUE = new Set(["pending", "draft", "needs_review"]);

function emptyRates() {
  return Object.fromEntries(RATE_FIELDS.map(([key]) => [key, ""])) as Record<string, string>;
}

function normStatus(row: Row) {
  return str(row.status).trim().toLowerCase().replace(/[\s-]+/g, "_");
}

function isQueue(row: Row) {
  return QUEUE.has(normStatus(row));
}

function isLive(row: Row) {
  const status = normStatus(row);
  if (status === "live" || status === "active") return true;
  return !status && bool(row.is_active);
}

function offerTitle(row: Row) {
  const title = str(row.title || row.name || row.headline).trim();
  if (title) return title;
  return str(row.text).trim() || "बिना शीर्षक";
}

function offerBody(row: Row) {
  const title = str(row.title || row.name || row.headline).trim();
  for (const key of ["body", "description", "subtitle", "content"]) {
    const text = str(row[key]).trim();
    if (text) return text;
  }
  const text = str(row.text).trim();
  if (text && text !== title && title) return text;
  return "";
}

function queuePill(row: Row) {
  const status = normStatus(row);
  if (status === "draft") return { label: "ड्राफ्ट", tone: "su" as const };
  if (status === "needs_review") return { label: "जांच", tone: "pd" as const };
  return { label: "लंबित", tone: "pd" as const };
}

function rowsHave(rows: Row[], keys: string[]) {
  return rows.some((row) => keys.some((key) => Object.prototype.hasOwnProperty.call(row, key) && row[key] != null && row[key] !== ""));
}

function ownedText(row: Row, keys: string[]) {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(row, key)) continue;
    const text = str(row[key]).trim();
    if (text) return text;
  }
  return "—";
}

function ownedNumber(row: Row, keys: string[]) {
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(row, key)) continue;
    if (row[key] == null || row[key] === "") continue;
    const n = Number(row[key]);
    if (!Number.isFinite(n)) return str(row[key]);
    return n.toLocaleString("en-IN");
  }
  return "—";
}

function ctrText(row: Row) {
  for (const key of ["ctr", "ctr_percent", "click_through_rate"]) {
    if (!Object.prototype.hasOwnProperty.call(row, key) || row[key] == null || row[key] === "") continue;
    const raw = row[key];
    if (typeof raw === "string" && raw.includes("%")) return raw;
    const n = Number(raw);
    if (!Number.isFinite(n)) return str(raw);
    if (key === "ctr_percent") return `${n.toLocaleString("en-IN")}%`;
    return n.toLocaleString("en-IN");
  }
  return "—";
}

function readRates(raw: unknown) {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Row;
  const out: Record<string, string> = {};
  for (const [key] of RATE_FIELDS) {
    if (record[key] == null || record[key] === "") continue;
    const n = Number(record[key]);
    out[key] = Number.isFinite(n) ? String(n) : str(record[key]);
  }
  return out;
}

export default function AdsDesk() {
  const qc = useQueryClient();
  const lock = useRef(false);
  const hydrated = useRef(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Note | null>(null);
  const [rates, setRates] = useState<Record<string, string>>(emptyRates);

  const offers = useQuery({
    queryKey: ["admin-table", "web_offers"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/web_offers?limit=500")),
  });
  const banners = useQuery({
    queryKey: ["admin-table", "referral_banners"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/referral_banners?limit=500")),
  });
  const settings = useQuery({
    queryKey: ["admin-table", "app_settings"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/app_settings?limit=500")),
  });

  useEffect(() => {
    if (!settings.isSuccess || hydrated.current) return;
    hydrated.current = true;
    const row = (settings.data ?? []).find((item) => str(item.key) === "ad_rate_card");
    setRates((prev) => ({ ...prev, ...readRates(row?.value) }));
    setReady(true);
  }, [settings.isSuccess, settings.data]);

  const offerRows = offers.data ?? [];
  const queue = useMemo(() => offerRows.filter(isQueue), [offerRows]);
  const live = useMemo(() => offerRows.filter(isLive), [offerRows]);
  const bannerRows = banners.data ?? [];

  const liveColumns = useMemo(() => {
    const columns: { key: string; label: string; render: (row: Row) => string }[] = [
      { key: "title", label: "शीर्षक", render: (row) => offerTitle(row) },
    ];
    if (rowsHave(live, ["placement", "slot", "position", "place"])) {
      columns.push({ key: "placement", label: "जगह", render: (row) => ownedText(row, ["placement", "slot", "position", "place"]) });
    }
    if (rowsHave(live, ["views", "view_count", "impressions"])) {
      columns.push({ key: "views", label: "व्यू", render: (row) => ownedNumber(row, ["views", "view_count", "impressions"]) });
    }
    if (rowsHave(live, ["clicks", "click_count"])) {
      columns.push({ key: "clicks", label: "क्लिक्स", render: (row) => ownedNumber(row, ["clicks", "click_count"]) });
    }
    if (rowsHave(live, ["ctr", "ctr_percent", "click_through_rate"])) {
      columns.push({ key: "ctr", label: "CTR", render: (row) => ctrText(row) });
    }
    return columns;
  }, [live]);

  async function run(confirmMsg: string | null, task: () => Promise<string | void>, ok: string) {
    if (lock.current) return;
    lock.current = true;
    try {
      if (confirmMsg && !window.confirm(confirmMsg)) return;
      setBusy(true);
      setBanner(null);
      const extra = await task();
      setBanner({ tone: "ok", text: extra || ok });
      await qc.invalidateQueries({ queryKey: ["admin-table", "web_offers"] });
    } catch (e: unknown) {
      setBanner({ tone: "bad", text: e instanceof Error ? e.message : "काम नहीं हुआ" });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function saveRates() {
    if (settings.isError || !ready) return;
    const value: Record<string, number | null> = {};
    for (const [key, label] of RATE_FIELDS) {
      const text = (rates[key] ?? "").trim();
      if (!text) {
        value[key] = null;
        continue;
      }
      const n = Number(text);
      if (!Number.isFinite(n) || n < 0) {
        setBanner({ tone: "bad", text: `${label}: दर शून्य या उससे बड़ी संख्या होनी चाहिए` });
        return;
      }
      value[key] = n;
    }
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setBanner(null);
    try {
      await apiFetch("/v1/admin/table/app_settings", {
        method: "POST",
        body: JSON.stringify({ key: "ad_rate_card", value }),
      });
      setBanner({ tone: "ok", text: "रेट कार्ड सेव हुआ" });
      await qc.invalidateQueries({ queryKey: ["admin-table", "app_settings"] });
    } catch (e: unknown) {
      setBanner({ tone: "bad", text: e instanceof Error ? e.message : "रेट कार्ड सेव नहीं हुआ" });
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  return (
    <div>
      <h2 style={{ margin: "0 0 12px", fontSize: 22 }}>विज्ञापन</h2>
      {offers.isError && (
        <div style={{ marginBottom: 12 }}>
          <ErrorBanner message={offers.error instanceof Error ? offers.error.message : "ऑफ़र लोड नहीं हुए"} onRetry={() => offers.refetch()} />
        </div>
      )}
      {banner && <Banner tone={banner.tone}>{banner.text}</Banner>}
      <KpiGrid>
        <Kpi label="जांच में" value={offers.isLoading ? "…" : queue.length.toLocaleString("en-IN")} hint="pending / draft / needs_review" />
        <Kpi label="लाइव" value={offers.isLoading ? "…" : live.length.toLocaleString("en-IN")} hint="live / active" />
        <Kpi label="रेफ़रल बैनर" value={banners.isLoading ? "…" : bannerRows.length.toLocaleString("en-IN")} />
      </KpiGrid>
      <div style={{ height: 12 }} />
      <Panel title="जांच के ऑफ़र">
        {offers.isLoading ? (
          <div className="ko-empty">लोड हो रहा है…</div>
        ) : queue.length === 0 ? (
          <div className="ko-empty">कोई ऑफ़र जांच में नहीं है</div>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: 12 }}>
            {queue.map((row, index) => {
              const id = str(row.id);
              const pill = queuePill(row);
              return (
                <div key={id || String(index)} className="ko-cd">
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
                    <b>{offerTitle(row)}</b>
                    <Pill tone={pill.tone}>{pill.label}</Pill>
                  </div>
                  {offerBody(row) ? <p style={{ margin: "0 0 10px", color: "#5b5a68", fontWeight: 600 }}>{offerBody(row)}</p> : null}
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                    <Btn
                      tone="ok"
                      disabled={busy || !id}
                      onClick={() =>
                        void run(null, async () => {
                          await apiFetch("/v1/admin/table/web_offers", {
                            method: "PATCH",
                            body: JSON.stringify({ id, status: "live" }),
                          });
                        }, "ऑफ़र लाइव हो गया")
                      }
                    >
                      Live karein
                    </Btn>
                    <Btn
                      tone="no"
                      disabled={busy || !id}
                      onClick={() =>
                        void run("क्या इस ऑफ़र को अस्वीकार करना है? राशि हो तो wallet में वापस जाएगी.", async () => {
                          const result = await apiFetch<{ credited?: number }>(`/v1/admin/offers/${id}/reject`, {
                            method: "POST",
                            body: "{}",
                          });
                          return result.credited ? `ऑफ़र अस्वीकृत. ₹${result.credited} wallet में वापस` : "ऑफ़र अस्वीकृत हुआ";
                        }, "ऑफ़र अस्वीकृत हुआ")
                      }
                    >
                      Reject
                    </Btn>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Panel>
      <div style={{ height: 12 }} />
      <Panel title="लाइव ऑफ़र">
        {offers.isLoading ? (
          <div className="ko-empty">लोड हो रहा है…</div>
        ) : (
          <DeskTable rows={live} rowKey={(row, index) => str(row.id, String(index))} empty="कोई लाइव ऑफ़र नहीं है" columns={liveColumns} />
        )}
      </Panel>
      <div style={{ height: 12 }} />
      <Panel title="रेट कार्ड">
        {settings.isError && (
          <div style={{ marginBottom: 12 }}>
            <ErrorBanner
              message={settings.error instanceof Error ? settings.error.message : "रेट कार्ड लोड नहीं हुआ"}
              onRetry={() => settings.refetch()}
            />
          </div>
        )}
        {settings.isLoading || (settings.isSuccess && !ready) ? (
          <div className="ko-empty">लोड हो रहा है…</div>
        ) : settings.isError ? null : (
          <>
            <p style={{ margin: "0 0 10px", color: "#7b7a88", fontWeight: 700, fontSize: 12 }}>
              रुपये में लिखें। खाली छोड़ने पर वह दर हट जाएगी।
            </p>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 8 }}>
              {RATE_FIELDS.map(([key, label]) => (
                <Field key={key} label={label}>
                  <TextInput
                    inputMode="decimal"
                    autoComplete="off"
                    value={rates[key] ?? ""}
                    onChange={(e) => setRates((prev) => ({ ...prev, [key]: e.target.value }))}
                  />
                </Field>
              ))}
            </div>
            <Btn tone="orange" disabled={busy || settings.isError} onClick={() => void saveRates()}>
              रेट कार्ड सेव करें
            </Btn>
          </>
        )}
      </Panel>
      <div style={{ height: 12 }} />
      <Panel title="रेफ़रल बैनर">
        {banners.isError && (
          <div style={{ marginBottom: 12 }}>
            <ErrorBanner
              message={banners.error instanceof Error ? banners.error.message : "बैनर लोड नहीं हुए"}
              onRetry={() => banners.refetch()}
            />
          </div>
        )}
        {banners.isLoading ? (
          <div className="ko-empty">लोड हो रहा है…</div>
        ) : (
          <DeskTable
            rows={bannerRows}
            rowKey={(row, index) => str(row.id, String(index))}
            empty="कोई रेफ़रल बैनर नहीं है"
            columns={[
              { key: "title", label: "शीर्षक", render: (row) => str(row.title || row.name).trim() || "बिना शीर्षक" },
              {
                key: "status",
                label: "स्थिति",
                render: (row) => {
                  if (Object.prototype.hasOwnProperty.call(row, "is_active")) {
                    return bool(row.is_active) ? "सक्रिय" : "बंद";
                  }
                  return str(row.status).trim() || "—";
                },
              },
              { key: "image", label: "चित्र", render: (row) => (str(row.image_url).trim() ? "है" : "—") },
              { key: "created_at", label: "समय", render: (row) => when(row.created_at) },
            ]}
          />
        )}
      </Panel>
    </div>
  );
}
