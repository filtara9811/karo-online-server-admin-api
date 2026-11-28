import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, asRecord, str } from "@/lib/api";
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
  TextArea,
  TextInput,
  when,
} from "@/components/admin/console-ui";

function errText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function listCount(data: unknown, ready: boolean) {
  if (!ready) return null;
  const rec = asRecord(data);
  const count = Number(rec.count);
  if (Number.isFinite(count)) return count;
  return asList(data).length;
}

function statusTone(status: string): "ok" | "pd" | "rj" | "su" | "bl" {
  const value = status.toLowerCase();
  if (value === "sent" || value === "delivered") return "ok";
  if (value === "failed" || value === "error") return "rj";
  if (value === "scheduled") return "bl";
  if (value === "queued") return "pd";
  return "su";
}

export default function BroadcastDesk() {
  const qc = useQueryClient();
  const [audience, setAudience] = useState("customers");
  const [zone, setZone] = useState("");
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [whenMode, setWhenMode] = useState<"now" | "later">("now");
  const [sendAt, setSendAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const customersQ = useQuery({
    queryKey: ["admin-audience", "customers"],
    queryFn: async () => apiFetch("/v1/admin/customers?limit=500"),
  });
  const vendorsQ = useQuery({
    queryKey: ["admin-audience", "vendors"],
    queryFn: async () => apiFetch("/v1/admin/vendors?limit=500"),
  });
  const staffQ = useQuery({
    queryKey: ["admin-staff-record"],
    queryFn: async () => asRecord(await apiFetch("/v1/admin/staff")),
  });
  const campaignsQ = useQuery({
    queryKey: ["admin-table", "notification_campaigns"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/notification_campaigns?limit=500")),
  });

  const customerCount = listCount(customersQ.data, customersQ.isSuccess);
  const vendorCount = listCount(vendorsQ.data, vendorsQ.isSuccess);
  const staffCount = staffQ.isSuccess ? (Array.isArray(staffQ.data?.profiles) ? staffQ.data.profiles.length : 0) : null;

  function showCount(value: number | null) {
    return value == null ? "—" : value.toLocaleString("en-IN");
  }

  async function submit() {
    if (title.trim().length < 1 || message.trim().length < 1) {
      setErr("Title aur message likhein.");
      return;
    }
    let sendIso: string | undefined;
    if (whenMode === "later") {
      if (!sendAt) {
        setErr("Samay chunein.");
        return;
      }
      const parsed = new Date(sendAt);
      if (Number.isNaN(parsed.getTime())) {
        setErr("Samay galat hai.");
        return;
      }
      sendIso = parsed.toISOString();
    }
    const audienceValue = zone.trim() ? `${audience}:${zone.trim()}` : audience;
    setBusy(true);
    setErr(null);
    setNote(null);
    try {
      if (whenMode === "now" && !zone.trim()) {
        const result = await apiFetch<{ targeted: number; sent: number; failed: number; reason?: string | null; capped?: boolean }>("/v1/admin/broadcast/send", {
          method: "POST",
          body: JSON.stringify({ title: title.trim(), message: message.trim(), audience }),
        });
        const why = result.reason === "fcm_not_configured" ? " FCM key saved nahi hai." : "";
        setNote(`Push: ${result.sent} device, ${result.targeted} log.${result.capped ? " Pehle 150." : ""}${why}`);
      } else {
        const body: Record<string, unknown> = {
          title: title.trim(),
          message: message.trim(),
          body: message.trim(),
          audience: audienceValue,
          status: "scheduled",
        };
        if (sendIso) body.send_at = sendIso;
        await apiFetch("/v1/admin/table/notification_campaigns", {
          method: "POST",
          body: JSON.stringify(body),
        });
        setNote("Schedule save ho gaya. Abhi push nahi gaya.");
      }
      setTitle("");
      setMessage("");
      await qc.invalidateQueries({ queryKey: ["admin-table", "notification_campaigns"] });
    } catch (error) {
      setErr(errText(error, "Campaign save fail"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <KpiGrid>
        <Kpi label="Customers" value={showCount(customerCount)} />
        <Kpi label="Vendors" value={showCount(vendorCount)} />
        <Kpi label="Staff" value={showCount(staffCount)} />
      </KpiGrid>
      {(customersQ.error || vendorsQ.error || staffQ.error) && (
        <div className="mb-3">
          <ErrorBanner
            message={errText(customersQ.error || vendorsQ.error || staffQ.error, "Audience count load fail")}
            onRetry={() => {
              customersQ.refetch();
              vendorsQ.refetch();
              staffQ.refetch();
            }}
          />
        </div>
      )}
      <div className="ko-grid-2">
        <Panel title="Naya broadcast">
          {err && (
            <div className="mb-3">
              <ErrorBanner message={err} />
            </div>
          )}
          {note && <Banner>{note}</Banner>}
          <Chips>
            <Chip on={audience === "customers"} onClick={() => setAudience("customers")}>
              Customers {customerCount == null ? "" : `(${customerCount.toLocaleString("en-IN")})`}
            </Chip>
            <Chip on={audience === "vendors"} onClick={() => setAudience("vendors")}>
              Vendors {vendorCount == null ? "" : `(${vendorCount.toLocaleString("en-IN")})`}
            </Chip>
            <Chip on={audience === "staff"} onClick={() => setAudience("staff")}>
              Staff {staffCount == null ? "" : `(${staffCount.toLocaleString("en-IN")})`}
            </Chip>
          </Chips>
          <Field label="Zone">
            <TextInput value={zone} onChange={(event) => setZone(event.target.value)} placeholder="Zone ka naam" />
          </Field>
          <Field label="Title">
            <TextInput value={title} onChange={(event) => setTitle(event.target.value)} />
          </Field>
          <Field label="Message">
            <TextArea rows={4} value={message} onChange={(event) => setMessage(event.target.value)} />
          </Field>
          <Chips>
            <Chip on={whenMode === "now"} onClick={() => setWhenMode("now")}>
              Abhi
            </Chip>
            <Chip on={whenMode === "later"} onClick={() => setWhenMode("later")}>
              Baad mein
            </Chip>
          </Chips>
          {whenMode === "later" && (
            <Field label="Samay">
              <TextInput type="datetime-local" value={sendAt} onChange={(event) => setSendAt(event.target.value)} />
            </Field>
          )}
          <Btn tone="orange" disabled={busy} onClick={submit}>
            Bhejein
          </Btn>
        </Panel>
        <Panel title="Phone par">
          <div
            style={{
              width: 260,
              margin: "0 auto",
              background: "#16151d",
              color: "#fff",
              borderRadius: 28,
              padding: 18,
              minHeight: 180,
            }}
          >
            <b style={{ display: "block" }}>{title.trim()}</b>
            <p style={{ margin: "8px 0 0", whiteSpace: "pre-wrap" }}>{message.trim()}</p>
          </div>
        </Panel>
      </div>
      <Panel title="Pichhli campaigns">
        {campaignsQ.error && (
          <div className="mb-3">
            <ErrorBanner message={errText(campaignsQ.error, "Campaign load fail")} onRetry={() => campaignsQ.refetch()} />
          </div>
        )}
        {campaignsQ.isLoading ? (
          <div className="ko-empty">Campaigns load ho rahe hain</div>
        ) : (
          <DeskTable
            empty="Koi campaign nahi."
            rows={campaignsQ.data ?? []}
            rowKey={(row) => str(row.id)}
            columns={[
              { key: "title", label: "Title", render: (row) => str(row.title || row.name, "—") },
              { key: "audience", label: "Audience", render: (row) => str(row.audience, "—") },
              {
                key: "status",
                label: "Status",
                render: (row) => {
                  const status = str(row.status, "—");
                  return <Pill tone={statusTone(status)}>{status}</Pill>;
                },
              },
              { key: "created_at", label: "Bana", render: (row) => when(row.created_at) },
            ]}
          />
        )}
      </Panel>
    </>
  );
}
