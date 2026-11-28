import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, asRecord, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { Banner, Btn, DeskTable, Kpi, KpiGrid, Panel, Pill, inr, when } from "@/components/admin/console-ui";

type Row = Record<string, unknown>;
type Note = { tone: "ok" | "bad"; text: string };
type Tone = "ok" | "pd" | "rj" | "su" | "bl";

function isPending(row: Row) {
  return str(row.status).trim().toLowerCase() === "pending";
}

function amountNumber(row: Row) {
  for (const key of ["amount_inr", "amount"]) {
    if (!Object.prototype.hasOwnProperty.call(row, key)) continue;
    if (row[key] == null || row[key] === "") continue;
    const n = Number(row[key]);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function amountText(row: Row) {
  const n = amountNumber(row);
  return n == null ? null : inr(n);
}

function vendorName(row: Row) {
  return str(row.business_name || row.owner_name || row.vendor_name).trim() || "बिना नाम";
}

function staffName(row: Row) {
  return str(row.staff_name || row.name).trim() || "बिना नाम";
}

function statusPill(row: Row): { label: string; tone: Tone } {
  const status = str(row.status).trim().toLowerCase();
  if (status === "pending") return { label: "लंबित", tone: "pd" };
  if (status === "success" || status === "approved" || status === "completed") return { label: "मंजूर", tone: "ok" };
  if (status === "paid") return { label: "भेज दिया", tone: "ok" };
  if (status === "failed" || status === "rejected" || status === "cancelled" || status === "canceled") {
    return { label: "अस्वीकृत", tone: "rj" };
  }
  if (!status) return { label: "—", tone: "su" };
  return { label: str(row.status), tone: "su" };
}

function maskPhone(raw: string) {
  let digits = raw.replace(/\D/g, "");
  if (digits.length > 10 && (digits.startsWith("91") || digits.startsWith("0"))) digits = digits.slice(-10);
  if (digits.length >= 7) return `${digits.slice(0, 2)}${"•".repeat(digits.length - 6)}${digits.slice(-4)}`;
  if (digits.length >= 3) return `${digits.slice(0, 1)}${"•".repeat(Math.max(2, digits.length - 1))}`;
  return "••••";
}

function maskUpi(value: string) {
  const at = value.indexOf("@");
  if (at <= 0) return maskPhone(value);
  const user = value.slice(0, at);
  const domain = value.slice(at);
  if (/^\d{8,}$/.test(user)) return `${maskPhone(user)}${domain}`;
  return `${user.slice(0, 2)}${"•".repeat(Math.max(4, user.length - 2))}${domain}`;
}

function contactMasked(row: Row) {
  const upi = str(row.upi_id || row.upi).trim();
  const phone = str(row.phone || row.mobile).trim();
  if (upi && phone && upi.replace(/\D/g, "") === phone.replace(/\D/g, "")) return maskPhone(phone);
  const parts = [upi ? maskUpi(upi) : "", phone ? maskPhone(phone) : ""].filter(Boolean);
  return parts.join(" · ") || "—";
}

export default function PayoutsDesk() {
  const qc = useQueryClient();
  const lock = useRef(false);
  const [busy, setBusy] = useState(false);
  const [banner, setBanner] = useState<Note | null>(null);

  const wallet = useQuery({
    queryKey: ["wallet-requests"],
    queryFn: async () => {
      const payload = await apiFetch("/v1/admin/wallet-requests?status=all");
      const raw = asRecord(payload);
      return Array.isArray(raw.requests) ? (raw.requests as Row[]) : asList(payload);
    },
  });
  const staff = useQuery({
    queryKey: ["admin-staff-withdrawals"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff/withdrawals")),
  });
  const finance = useQuery({
    queryKey: ["admin-finance-summary"],
    queryFn: async () => apiFetch<{ monthGmv: number; monthOrders: number; openRefunds: number }>("/v1/admin/finance/summary"),
  });
  const refunds = useQuery({
    queryKey: ["admin-refunds"],
    queryFn: async () => {
      const payload = await apiFetch<{ refunds: Row[] }>("/v1/admin/refunds");
      return payload.refunds ?? [];
    },
  });

  const walletRows = wallet.data ?? [];
  const staffRows = staff.data ?? [];
  const pendingWallet = useMemo(() => walletRows.filter(isPending), [walletRows]);
  const pendingStaff = useMemo(() => staffRows.filter(isPending), [staffRows]);
  const pendingSum = useMemo(() => {
    let sum = 0;
    let any = false;
    for (const row of pendingWallet) {
      const n = amountNumber(row);
      if (n == null) continue;
      any = true;
      sum += n;
    }
    return any ? sum : null;
  }, [pendingWallet]);

  async function refresh() {
    await qc.invalidateQueries({ queryKey: ["wallet-requests"] });
    await qc.invalidateQueries({ queryKey: ["admin-staff-withdrawals"] });
  }

  async function run(confirmMsg: string | null, task: () => Promise<{ text: string; tone?: "ok" | "bad" }>) {
    if (lock.current) return;
    lock.current = true;
    try {
      if (confirmMsg && !window.confirm(confirmMsg)) return;
      setBusy(true);
      setBanner(null);
      const result = await task();
      setBanner({ tone: result.tone ?? "ok", text: result.text });
      await refresh();
    } catch (e: unknown) {
      setBanner({ tone: "bad", text: e instanceof Error ? e.message : "काम नहीं हुआ" });
      await refresh();
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function payAll() {
    const batch = pendingWallet.slice();
    if (!batch.length) return;
    await run(`क्या ${batch.length} लंबित वॉलेट अनुरोध एक-एक करके मंजूर करने हैं?`, async () => {
      let ok = 0;
      let failed = 0;
      for (const row of batch) {
        const id = str(row.id);
        if (!id) {
          failed += 1;
          continue;
        }
        try {
          await apiFetch(`/v1/admin/wallet-requests/${id}/approve`, {
            method: "POST",
            body: JSON.stringify({}),
          });
          ok += 1;
        } catch {
          failed += 1;
        }
      }
      const text = failed ? `${ok} भुगतान हो गए, ${failed} असफल` : `${ok} भुगतान हो गए`;
      return { text, tone: failed ? "bad" : "ok" };
    });
  }

  return (
    <div>
      <h2 style={{ margin: "0 0 12px", fontSize: 22 }}>भुगतान</h2>
      {wallet.isError && (
        <div style={{ marginBottom: 12 }}>
          <ErrorBanner
            message={wallet.error instanceof Error ? wallet.error.message : "वॉलेट अनुरोध लोड नहीं हुए"}
            onRetry={() => wallet.refetch()}
          />
        </div>
      )}
      {staff.isError && (
        <div style={{ marginBottom: 12 }}>
          <ErrorBanner
            message={staff.error instanceof Error ? staff.error.message : "स्टाफ निकासी लोड नहीं हुई"}
            onRetry={() => staff.refetch()}
          />
        </div>
      )}
      {banner && <Banner tone={banner.tone}>{banner.text}</Banner>}
      <KpiGrid>
        <Kpi label="लंबित वॉलेट" value={wallet.isLoading ? "…" : pendingWallet.length.toLocaleString("en-IN")} hint="अनुरोध" />
        <Kpi
          label="लंबित राशि"
          value={wallet.isLoading ? "…" : pendingSum == null ? "—" : inr(pendingSum)}
          hint={pendingSum == null ? "राशि नहीं मिली" : "लंबित अनुरोधों का जोड़"}
        />
        <Kpi label="लंबित निकासी" value={staff.isLoading ? "…" : pendingStaff.length.toLocaleString("en-IN")} hint="स्टाफ" />
        <Kpi label="Is mahine GMV" value={finance.isLoading ? "…" : inr(finance.data?.monthGmv ?? 0)} hint={`${finance.data?.monthOrders ?? 0} orders`} />
      </KpiGrid>
      <div style={{ height: 12 }} />
      <Panel
        title="विक्रेता वॉलेट"
        aside={
          <Btn tone="orange" disabled={busy || !pendingWallet.length} onClick={() => void payAll()}>
            Sab ko bhejein
          </Btn>
        }
      >
        {wallet.isLoading ? (
          <div className="ko-empty">लोड हो रहा है…</div>
        ) : (
          <DeskTable
            rows={walletRows}
            rowKey={(row, index) => str(row.id, String(index))}
            empty="कोई वॉलेट अनुरोध नहीं है"
            columns={[
              { key: "vendor", label: "विक्रेता", render: (row) => <b>{vendorName(row)}</b> },
              { key: "amount", label: "राशि", render: (row) => amountText(row) ?? "—" },
              {
                key: "status",
                label: "स्थिति",
                render: (row) => {
                  const pill = statusPill(row);
                  return <Pill tone={pill.tone}>{pill.label}</Pill>;
                },
              },
              { key: "created_at", label: "समय", render: (row) => when(row.created_at) },
              {
                key: "action",
                label: "कार्रवाई",
                render: (row) =>
                  isPending(row) ? (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <Btn
                        tone="ok"
                        disabled={busy || !str(row.id)}
                        onClick={() => {
                          const id = str(row.id);
                          if (!id) return;
                          const amount = amountText(row);
                          const name = vendorName(row);
                          void run(
                            amount ? `क्या ${name} को ${amount} का भुगतान मंजूर करना है?` : `क्या ${name} का भुगतान मंजूर करना है?`,
                            async () => {
                              await apiFetch(`/v1/admin/wallet-requests/${id}/approve`, {
                                method: "POST",
                                body: JSON.stringify({}),
                              });
                              return { text: "भुगतान मंजूर हुआ" };
                            },
                          );
                        }}
                      >
                        Pay
                      </Btn>
                      <Btn
                        tone="no"
                        disabled={busy || !str(row.id)}
                        onClick={() => {
                          const id = str(row.id);
                          if (!id) return;
                          void run(`क्या ${vendorName(row)} का वॉलेट अनुरोध अस्वीकार करना है?`, async () => {
                            await apiFetch(`/v1/admin/wallet-requests/${id}/reject`, {
                              method: "POST",
                              body: JSON.stringify({}),
                            });
                            return { text: "अनुरोध अस्वीकृत हुआ" };
                          });
                        }}
                      >
                        Reject
                      </Btn>
                    </div>
                  ) : (
                    "—"
                  ),
              },
            ]}
          />
        )}
      </Panel>
      <div style={{ height: 12 }} />
      <Panel title="स्टाफ निकासी">
        {staff.isLoading ? (
          <div className="ko-empty">लोड हो रहा है…</div>
        ) : (
          <DeskTable
            rows={staffRows}
            rowKey={(row, index) => str(row.id, String(index))}
            empty="कोई स्टाफ निकासी नहीं है"
            columns={[
              { key: "staff", label: "स्टाफ", render: (row) => <b>{staffName(row)}</b> },
              { key: "amount", label: "राशि", render: (row) => amountText(row) ?? "—" },
              { key: "contact", label: "UPI / फ़ोन", render: (row) => contactMasked(row) },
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
                render: (row) =>
                  isPending(row) ? (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <Btn
                        tone="ok"
                        disabled={busy || !str(row.id)}
                        onClick={() => {
                          const id = str(row.id);
                          if (!id) return;
                          const amount = amountText(row);
                          const name = staffName(row);
                          void run(amount ? `क्या ${name} को ${amount} भेजना है?` : `क्या ${name} की निकासी भेजनी है?`, async () => {
                            await apiFetch(`/v1/admin/staff/withdrawals/${id}/paid`, {
                              method: "POST",
                              body: JSON.stringify({}),
                            });
                            return { text: "निकासी भेज दी गई" };
                          });
                        }}
                      >
                        Send
                      </Btn>
                      <Btn
                        tone="no"
                        disabled={busy || !str(row.id)}
                        onClick={() => {
                          const id = str(row.id);
                          if (!id) return;
                          void run(`क्या ${staffName(row)} की निकासी अस्वीकार करनी है?`, async () => {
                            await apiFetch(`/v1/admin/staff/withdrawals/${id}/rejected`, {
                              method: "POST",
                              body: JSON.stringify({}),
                            });
                            return { text: "निकासी अस्वीकृत हुई" };
                          });
                        }}
                      >
                        Reject
                      </Btn>
                    </div>
                  ) : (
                    "—"
                  ),
              },
            ]}
          />
        )}
      </Panel>
      <div style={{ height: 12 }} />
      <Panel title="Refund queue" aside={<span>{refunds.data?.length ?? 0}</span>}>
        <DeskTable
          empty="Koi refund pending nahi"
          rows={refunds.data ?? []}
          rowKey={(row) => str(row.id)}
          columns={[
            { key: "code", label: "Order", render: (row) => str(row.code || row.id) },
            { key: "name", label: "Naam", render: (row) => str(row.name, "—") },
            { key: "amount", label: "Raqam", render: (row) => inr(row.amount) },
            { key: "status", label: "Status", render: (row) => <Pill tone="pd">{str(row.status)}</Pill> },
            {
              key: "act",
              label: "",
              render: (row) => (
                <div style={{ display: "flex", gap: 6 }}>
                  <Btn
                    tone="ok"
                    disabled={busy}
                    onClick={() => {
                      const id = str(row.id);
                      if (!id || !window.confirm("Refund manzoor karein?")) return;
                      void apiFetch(`/v1/admin/refunds/${id}`, { method: "POST", body: JSON.stringify({ action: "approve", reason: "Admin manzoor" }) })
                        .then(async () => {
                          setBanner({ tone: "ok", text: "Refund manzoor" });
                          await qc.invalidateQueries({ queryKey: ["admin-refunds"] });
                          await qc.invalidateQueries({ queryKey: ["admin-finance-summary"] });
                        })
                        .catch((error: unknown) => setBanner({ tone: "bad", text: error instanceof Error ? error.message : "Refund nahi hua" }));
                    }}
                  >
                    Manzoor
                  </Btn>
                  <Btn
                    tone="no"
                    disabled={busy}
                    onClick={() => {
                      const id = str(row.id);
                      if (!id || !window.confirm("Refund mana karein?")) return;
                      void apiFetch(`/v1/admin/refunds/${id}`, { method: "POST", body: JSON.stringify({ action: "reject", reason: "Admin mana" }) })
                        .then(async () => {
                          setBanner({ tone: "ok", text: "Refund mana" });
                          await qc.invalidateQueries({ queryKey: ["admin-refunds"] });
                        })
                        .catch((error: unknown) => setBanner({ tone: "bad", text: error instanceof Error ? error.message : "Refund nahi hua" }));
                    }}
                  >
                    Mana
                  </Btn>
                </div>
              ),
            },
          ]}
        />
      </Panel>
    </div>
  );
}
