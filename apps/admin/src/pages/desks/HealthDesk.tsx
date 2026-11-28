import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { Btn, Chip, Chips, DeskTable, Drawer, Field, Kpi, KpiGrid, Panel, Pill, when } from "@/components/admin/console-ui";

function errText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function statusOf(row: Record<string, unknown>) {
  if (!("status" in row) || row.status == null || str(row.status) === "") return "open";
  return str(row.status).toLowerCase();
}

function isFixed(status: string) {
  return status === "resolved" || status === "closed" || status === "fixed";
}

function isOpen(status: string) {
  return !isFixed(status) && status !== "ignored";
}

function isNew(status: string) {
  return status === "new" || status === "open";
}

function createdToday(value: unknown) {
  if (value == null || value === "") return false;
  const date = new Date(str(value));
  if (Number.isNaN(date.getTime())) return false;
  const now = new Date();
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
}

function stackText(row: Record<string, unknown>) {
  for (const key of ["stack_trace", "stack", "stacktrace"]) {
    if (!(key in row) || row[key] == null || row[key] === "") continue;
    const value = row[key];
    if (typeof value === "string") return value;
    if (typeof value === "object") return JSON.stringify(value, null, 2);
  }
  return "";
}

function statusTone(status: string): "ok" | "pd" | "rj" | "su" | "bl" {
  if (isFixed(status)) return "ok";
  if (status === "ignored") return "su";
  if (status === "seen") return "bl";
  return "pd";
}

export default function HealthDesk() {
  const qc = useQueryClient();
  const [chip, setChip] = useState<"khule" | "naye" | "fixed" | "sab">("khule");
  const [role, setRole] = useState("sab");
  const [openId, setOpenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const reportsQ = useQuery({
    queryKey: ["admin-table", "feedback_reports"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/feedback_reports?limit=500")),
  });
  const rows = reportsQ.data ?? [];
  const hasCreated = rows.some((row) => "created_at" in row);
  const hasRole = rows.some((row) => "reporter_role" in row && str(row.reporter_role));
  const roles = useMemo(() => {
    const found = new Set<string>();
    for (const row of rows) {
      const value = str(row.reporter_role);
      if (value) found.add(value);
    }
    return [...found];
  }, [rows]);

  const openCount = rows.filter((row) => isOpen(statusOf(row))).length;
  const resolvedCount = rows.filter((row) => isFixed(statusOf(row))).length;
  const todayCount = rows.filter((row) => createdToday(row.created_at)).length;

  const filtered = rows.filter((row) => {
    const status = statusOf(row);
    if (chip === "khule" && !isOpen(status)) return false;
    if (chip === "naye" && !isNew(status)) return false;
    if (chip === "fixed" && !isFixed(status)) return false;
    if (role !== "sab" && str(row.reporter_role) !== role) return false;
    return true;
  });

  const open = rows.find((row) => str(row.id) === openId) ?? null;
  const stack = open ? stackText(open) : "";

  async function mark(status: string) {
    if (!open) return;
    setBusy(true);
    setErr(null);
    try {
      await apiFetch("/v1/admin/table/feedback_reports", {
        method: "PATCH",
        body: JSON.stringify({ id: str(open.id), status }),
      });
      await qc.invalidateQueries({ queryKey: ["admin-table", "feedback_reports"] });
    } catch (error) {
      setErr(errText(error, "Status save fail"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <KpiGrid>
        <Kpi
          label="Reports clear"
          value={reportsQ.isLoading || !rows.length ? "—" : `${Math.round((resolvedCount / rows.length) * 100)}%`}
          hint="feedback reports. Crash tool juda nahi"
        />
        <Kpi label="Khule" value={reportsQ.isLoading ? "—" : openCount} onClick={() => setChip("khule")} highlight={chip === "khule"} />
        <Kpi label="Hal" value={reportsQ.isLoading ? "—" : resolvedCount} onClick={() => setChip("fixed")} highlight={chip === "fixed"} />
        {hasCreated && <Kpi label="Aaj" value={todayCount} />}
      </KpiGrid>
      <Chips>
        <Chip on={chip === "khule"} onClick={() => setChip("khule")}>
          Khule
        </Chip>
        <Chip on={chip === "naye"} onClick={() => setChip("naye")}>
          Naye
        </Chip>
        <Chip on={chip === "fixed"} onClick={() => setChip("fixed")}>
          Fixed
        </Chip>
        <Chip on={chip === "sab"} onClick={() => setChip("sab")}>
          Sab
        </Chip>
      </Chips>
      {hasRole && (
        <Chips>
          <Chip on={role === "sab"} onClick={() => setRole("sab")}>
            Sabhi
          </Chip>
          {roles.map((value) => (
            <Chip key={value} on={role === value} onClick={() => setRole(value)}>
              {value}
            </Chip>
          ))}
        </Chips>
      )}
      {reportsQ.error && (
        <div className="mb-3">
          <ErrorBanner message={errText(reportsQ.error, "Reports load fail")} onRetry={() => reportsQ.refetch()} />
        </div>
      )}
      <Panel title="Issues">
        {reportsQ.isLoading ? (
          <div className="ko-empty">Issues load ho rahe hain</div>
        ) : (
          <DeskTable
            empty="Is filter me koi issue nahi."
            rows={filtered}
            rowKey={(row) => str(row.id)}
            columns={[
              {
                key: "message",
                label: "Issue",
                render: (row) => (
                  <button
                    type="button"
                    onClick={() => setOpenId(str(row.id))}
                    style={{ background: "none", border: 0, padding: 0, font: "inherit", textAlign: "left", cursor: "pointer" }}
                  >
                    {str(row.message, "—")}
                  </button>
                ),
              },
              {
                key: "status",
                label: "Status",
                render: (row) => {
                  const status = statusOf(row);
                  return <Pill tone={statusTone(status)}>{status}</Pill>;
                },
              },
              ...(hasRole
                ? [
                    {
                      key: "reporter_role",
                      label: "Role",
                      render: (row: Record<string, unknown>) => str(row.reporter_role, "—"),
                    },
                  ]
                : []),
              { key: "created_at", label: "Samay", render: (row) => ("created_at" in row ? when(row.created_at) : "—") },
            ]}
          />
        )}
      </Panel>
      {open && (
        <Drawer
          title={str(open.page_title || open.message, "Issue").slice(0, 80)}
          subtitle={statusOf(open)}
          onClose={() => setOpenId(null)}
          footer={
            <>
              <Btn disabled={busy} onClick={() => mark("seen")}>
                Dekh liya
              </Btn>
              <Btn tone="ok" disabled={busy} onClick={() => mark("resolved")}>
                Fix ho gaya
              </Btn>
              <Btn tone="no" disabled={busy} onClick={() => mark("ignored")}>
                Ignore
              </Btn>
            </>
          }
        >
          {err && (
            <div className="mb-3">
              <ErrorBanner message={err} />
            </div>
          )}
          <Field label="Message">
            <span style={{ whiteSpace: "pre-wrap", fontWeight: 600 }}>{str(open.message, "—")}</span>
          </Field>
          {"page_path" in open && (
            <Field label="Page">
              <span>{str(open.page_path, "—")}</span>
            </Field>
          )}
          {"reporter_role" in open && (
            <Field label="Role">
              <span>{str(open.reporter_role, "—")}</span>
            </Field>
          )}
          {"created_at" in open && (
            <Field label="Samay">
              <span>{when(open.created_at)}</span>
            </Field>
          )}
          <Field label="Status">
            <span>{statusOf(open)}</span>
          </Field>
          {stack && (
            <Field label="Stack">
              <pre style={{ whiteSpace: "pre-wrap", fontSize: 12, margin: 0 }}>{stack}</pre>
            </Field>
          )}
        </Drawer>
      )}
    </>
  );
}
