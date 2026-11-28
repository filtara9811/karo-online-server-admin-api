import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, asRecord, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { Banner, Btn, Chip, Chips, DeskTable, Panel, Pill, when } from "@/components/admin/console-ui";

function errText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function peopleFromStaff(data: unknown) {
  const rec = asRecord(data);
  const profiles = Array.isArray(rec.profiles) ? (rec.profiles as Record<string, unknown>[]) : [];
  const staff = Array.isArray(rec.staff) ? (rec.staff as Record<string, unknown>[]) : [];
  const rows = profiles.length ? profiles : staff;
  const seen = new Set<string>();
  const people: { id: string; name: string }[] = [];
  for (const row of rows) {
    const id = str(row.user_id || row.id);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    people.push({ id, name: str(row.name || row.email || row.phone, "Staff") });
  }
  return people;
}

function reporterName(row: Record<string, unknown>) {
  for (const key of ["reporter_name", "name", "customer_name", "user_name", "full_name"]) {
    const value = str(row[key]).trim();
    if (value) return value;
  }
  return "";
}

function reporterPhone(row: Record<string, unknown>) {
  for (const key of ["phone", "reporter_phone", "customer_phone", "mobile", "whatsapp"]) {
    const value = str(row[key]).trim();
    if (value) return value;
  }
  return "";
}

function maskPhone(phone: string) {
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 6) return "••••";
  return `${digits.slice(0, 2)}••••${digits.slice(-2)}`;
}

function telHref(phone: string) {
  const clean = phone.replace(/[^\d+]/g, "");
  return clean ? `tel:${clean}` : "";
}

function priorityOf(row: Record<string, unknown>): { label: string; tone: "rj" | "pd" | "su" | "bl" } {
  const raw = str(row.severity || row.priority).trim();
  if (!raw) return { label: "Normal", tone: "su" };
  const value = raw.toLowerCase();
  if (value === "h" || value === "high" || value === "urgent" || value === "critical") return { label: "Urgent", tone: "rj" };
  if (value === "l" || value === "low") return { label: "Low", tone: "bl" };
  if (value === "m" || value === "med" || value === "medium" || value === "normal") return { label: "Normal", tone: "pd" };
  return { label: raw, tone: "pd" };
}

function isResolved(row: Record<string, unknown>) {
  const status = str(row.status, "open").toLowerCase();
  return status === "resolved" || status === "closed" || status === "fixed";
}

function safeHttp(url: string) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.toString();
  } catch {
    return "";
  }
  return "";
}

export default function FeedbackPage() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<"open" | "resolved">("open");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const reportsQ = useQuery({
    queryKey: ["admin-table", "feedback_reports"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/feedback_reports?limit=500")),
  });
  const staffQ = useQuery({
    queryKey: ["admin-staff-record"],
    queryFn: async () => asRecord(await apiFetch("/v1/admin/staff")),
  });

  const people = peopleFromStaff(staffQ.data);
  const rows = reportsQ.data ?? [];
  const filtered = useMemo(
    () => rows.filter((row) => (filter === "resolved" ? isResolved(row) : !isResolved(row))),
    [rows, filter],
  );

  async function patchReport(id: string, body: Record<string, unknown>, ok: string) {
    setBusyId(id);
    setErr(null);
    setNote(null);
    try {
      await apiFetch("/v1/admin/table/feedback_reports", {
        method: "PATCH",
        body: JSON.stringify({ id, ...body }),
      });
      setNote(ok);
      await qc.invalidateQueries({ queryKey: ["admin-table", "feedback_reports"] });
    } catch (error) {
      setErr(errText(error, "Update fail"));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <Panel title="Support tickets" aside={<span>{reportsQ.isLoading ? "Load ho raha hai" : `${filtered.length} ticket`}</span>}>
      <Chips>
        <Chip on={filter === "open"} onClick={() => setFilter("open")}>
          Khule{reportsQ.isSuccess ? ` (${rows.filter((row) => !isResolved(row)).length})` : ""}
        </Chip>
        <Chip on={filter === "resolved"} onClick={() => setFilter("resolved")}>
          Hal{reportsQ.isSuccess ? ` (${rows.filter((row) => isResolved(row)).length})` : ""}
        </Chip>
      </Chips>
      {reportsQ.error && (
        <div className="mb-3">
          <ErrorBanner message={errText(reportsQ.error, "Feedback load fail")} onRetry={() => reportsQ.refetch()} />
        </div>
      )}
      {staffQ.error && (
        <div className="mb-3">
          <ErrorBanner message={errText(staffQ.error, "Staff load fail")} onRetry={() => staffQ.refetch()} />
        </div>
      )}
      {err && (
        <div className="mb-3">
          <ErrorBanner message={err} />
        </div>
      )}
      {note && <Banner>{note}</Banner>}
      {reportsQ.isLoading ? (
        <div className="ko-empty">Reports load ho rahe hain</div>
      ) : (
        <DeskTable
          empty={filter === "resolved" ? "Koi hal hua ticket nahi." : "Koi khula ticket nahi."}
          rows={filtered}
          rowKey={(row) => str(row.id)}
          columns={[
            {
              key: "id",
              label: "Id",
              render: (row) => <span title={str(row.id)}>{str(row.id).slice(0, 8)}</span>,
            },
            {
              key: "name",
              label: "Naam",
              render: (row) => reporterName(row) || "—",
            },
            {
              key: "message",
              label: "Message",
              render: (row) => {
                const shot = safeHttp(str(row.screenshot_url));
                return (
                  <div>
                    <div style={{ whiteSpace: "pre-wrap" }}>{str(row.message, "—")}</div>
                    <small style={{ color: "#7b7a88" }}>
                      {[str(row.reporter_role), when(row.created_at)].filter((part) => part && part !== "—").join(" · ")}
                    </small>
                    {shot && (
                      <div>
                        <a href={shot} target="_blank" rel="noreferrer">
                          Screenshot
                        </a>
                      </div>
                    )}
                  </div>
                );
              },
            },
            {
              key: "priority",
              label: "Priority",
              render: (row) => {
                const priority = priorityOf(row);
                return <Pill tone={priority.tone}>{priority.label}</Pill>;
              },
            },
            {
              key: "assigned_to",
              label: "Kis ko",
              render: (row) => {
                const id = str(row.id);
                const assigned = str(row.assigned_to);
                return (
                  <select
                    className="ko-in"
                    value={assigned}
                    disabled={busyId === id || staffQ.isLoading}
                    onChange={(event) => {
                      void patchReport(id, { assigned_to: event.target.value || null }, "Ticket assign ho gaya.");
                    }}
                  >
                    <option value="">—</option>
                    {assigned && !people.some((person) => person.id === assigned) && (
                      <option value={assigned}>{assigned.slice(0, 8)}</option>
                    )}
                    {people.map((person) => (
                      <option key={person.id} value={person.id}>
                        {person.name}
                      </option>
                    ))}
                  </select>
                );
              },
            },
            {
              key: "call",
              label: "Call",
              render: (row) => {
                const phone = reporterPhone(row);
                const href = telHref(phone);
                if (!phone || !href) return "—";
                return (
                  <a className="ko-btn" href={href}>
                    Call · {maskPhone(phone)}
                  </a>
                );
              },
            },
            {
              key: "hal",
              label: "",
              render: (row) => (
                <Btn
                  tone="ok"
                  disabled={busyId === str(row.id) || isResolved(row)}
                  onClick={() => patchReport(str(row.id), { status: "resolved" }, "Ticket hal ho gaya.")}
                >
                  Hal
                </Btn>
              ),
            },
          ]}
        />
      )}
    </Panel>
  );
}
