import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import {
  Banner,
  Bars,
  Btn,
  Chip,
  Chips,
  DeskTable,
  Field,
  Kpi,
  KpiGrid,
  Panel,
  TextArea,
  TextInput,
  when,
} from "@/components/admin/console-ui";

const TASK_TYPES = [
  ["onboard", "Dukaan jodein"],
  ["kyc", "KYC"],
  ["standee", "Standee"],
  ["call", "Call"],
  ["survey", "Survey"],
  ["custom", "Custom"],
  ["category", "Category"],
  ["care", "Customer care"],
  ["review", "Review"],
] as const;

const DUE = ["Aaj", "Kal", "Is hafte"] as const;

function mentionsDuplicate(row: Record<string, unknown>) {
  for (const value of Object.values(row)) {
    if (typeof value === "string" && value.toLowerCase().includes("duplicate")) return true;
    if (value && typeof value === "object") {
      try {
        if (JSON.stringify(value).toLowerCase().includes("duplicate")) return true;
      } catch {
        /* ignore circular values */
      }
    }
  }
  return false;
}

function isFlagged(row: Record<string, unknown>) {
  const status = str(row.status).toLowerCase();
  return status === "flagged" || status === "fraud" || status === "shak";
}

function countsFor(rows: Record<string, unknown>[], key: string) {
  if (!rows.some((row) => key in row)) return [];
  const map = new Map<string, number>();
  for (const row of rows) {
    const label = str(row[key], "—");
    map.set(label, (map.get(label) ?? 0) + 1);
  }
  return [...map.entries()].map(([label, value]) => ({ label, value }));
}

export default function OnboardingDesk() {
  const qc = useQueryClient();
  const [staffIds, setStaffIds] = useState<string[]>([]);
  const [taskType, setTaskType] = useState("onboard");
  const [title, setTitle] = useState("");
  const [shop, setShop] = useState("");
  const [target, setTarget] = useState("");
  const [noteText, setNoteText] = useState("");
  const [due, setDue] = useState<(typeof DUE)[number]>("Aaj");
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const deskQ = useQuery({
    queryKey: ["admin-staff-desk"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff/desk")),
  });
  const staffQ = useQuery({
    queryKey: ["admin-staff"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff")),
  });
  const tasksQ = useQuery({
    queryKey: ["admin-staff-tasks"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/staff_tasks")),
  });

  const desk = deskQ.data ?? [];
  const staff = staffQ.data ?? [];
  const tasks = tasksQ.data ?? [];
  const showTarget = taskType === "onboard" || taskType === "standee" || taskType === "survey";
  const kindBars = countsFor(desk, "kind");
  const statusBars = countsFor(desk, "status");
  const fraud = desk.filter((row) => mentionsDuplicate(row) || isFlagged(row));

  const board = useMemo(() => {
    const hasKind = desk.some((row) => "kind" in row && str(row.kind));
    if (desk.length) {
      const map = new Map<string, { id: string; name: string; count: number; kinds: string }>();
      for (const row of desk) {
        const name = str(row.staff_name, "—");
        const current = map.get(name) ?? { id: name, name, count: 0, kinds: "" };
        current.count += 1;
        const kind = str(row.kind);
        if (kind && !current.kinds.split(", ").includes(kind)) {
          current.kinds = current.kinds ? `${current.kinds}, ${kind}` : kind;
        }
        map.set(name, current);
      }
      return { source: "desk" as const, hasKind, rows: [...map.values()].sort((a, b) => b.count - a.count) };
    }
    const names = new Map(staff.map((row) => [str(row.id), str(row.name, "Staff")]));
    const map = new Map<string, { id: string; name: string; count: number; kinds: string }>();
    for (const row of tasks) {
      const name = names.get(str(row.staff_id)) || str(row.staff_name, "—");
      const current = map.get(name) ?? { id: name, name, count: 0, kinds: "" };
      current.count += 1;
      map.set(name, current);
    }
    return { source: "tasks" as const, hasKind: false, rows: [...map.values()].sort((a, b) => b.count - a.count) };
  }, [desk, staff, tasks]);

  const err = deskQ.error || staffQ.error || tasksQ.error;

  function toggleStaff(id: string) {
    setStaffIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  }

  async function sendTasks() {
    const clean = title.trim().replace(/^URGENT:\s*/i, "");
    if (!staffIds.length) {
      setNote({ tone: "bad", text: "Staff chunein" });
      return;
    }
    if (clean.length < 2) {
      setNote({ tone: "bad", text: "Kaam ka title likhein" });
      return;
    }
    const count = Math.floor(Number(target));
    setBusy("task");
    setNote(null);
    try {
      for (const id of staffIds) {
        await apiFetch("/v1/admin/staff/tasks", {
          method: "POST",
          body: JSON.stringify({
            staff_id: id,
            title: urgent ? `URGENT: ${clean}` : clean,
            task_type: taskType,
            shop_name: shop.trim() || undefined,
            note: noteText.trim() || undefined,
            due_label: due,
            target_count: showTarget && count > 0 ? Math.min(500, count) : undefined,
          }),
        });
      }
      setTitle("");
      setShop("");
      setTarget("");
      setNoteText("");
      setNote({
        tone: "ok",
        text: staffIds.length > 1 ? `${staffIds.length} staff ko alag-alag task bheja` : "Task bhej diya",
      });
      await qc.invalidateQueries({ queryKey: ["admin-staff-tasks"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Task nahi gaya" });
    } finally {
      setBusy("");
    }
  }

  async function approve(id: string) {
    if (!id) return;
    setBusy(id);
    setNote(null);
    try {
      await apiFetch(`/v1/admin/staff/desk/${id}/approve`, { method: "POST" });
      setNote({ tone: "ok", text: "Approve ho gaya" });
      await qc.invalidateQueries({ queryKey: ["admin-staff-desk"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Approve nahi hua" });
    } finally {
      setBusy("");
    }
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {err && (
        <ErrorBanner
          message={err instanceof Error ? err.message : "Onboarding desk load nahi hua"}
          onRetry={() => {
            void deskQ.refetch();
            void staffQ.refetch();
            void tasksQ.refetch();
          }}
        />
      )}
      {note && <Banner tone={note.tone}>{note.text}</Banner>}
      <KpiGrid>
        <Kpi highlight label="Intezar" value={desk.length} hint="desk par pending" />
        <Kpi label="Staff" value={staff.length} />
      </KpiGrid>
      {!!kindBars.length && (
        <Panel title="Kind ke hisaab se">
          <Bars rows={kindBars} />
        </Panel>
      )}
      {!!statusBars.length && (
        <Panel title="Status ke hisaab se">
          <Bars rows={statusBars} />
        </Panel>
      )}
      <div className="ko-grid-2">
        <Panel title={`Intezar (${desk.length})`}>
          <DeskTable
            empty="Koi item intezar me nahi"
            rows={desk}
            rowKey={(row, index) => str(row.id, String(index))}
            columns={[
              { key: "title", label: "Kaam", render: (row) => str(row.title, "Item") },
              { key: "staff_name", label: "Staff", render: (row) => str(row.staff_name, "—") },
              ...("kind" in (desk[0] ?? {})
                ? [{ key: "kind", label: "Kind", render: (row: Record<string, unknown>) => str(row.kind, "—") }]
                : []),
              ...("parent_name" in (desk[0] ?? {})
                ? [{ key: "parent_name", label: "Parent", render: (row: Record<string, unknown>) => str(row.parent_name, "—") }]
                : []),
              { key: "created_at", label: "Kab", render: (row) => when(row.created_at) },
              {
                key: "action",
                label: "",
                render: (row) => (
                  <Btn tone="ok" disabled={busy === str(row.id)} onClick={() => void approve(str(row.id))}>
                    {busy === str(row.id) ? "Ho raha hai…" : "Approve"}
                  </Btn>
                ),
              },
            ]}
          />
        </Panel>
        <Panel title="Task dein">
          <p className="ko-note">Ek se zyada staff chunein to har ek ko alag request jayegi.</p>
          <div className="ko-field">
            <span>Staff</span>
            <Chips>
              {staff.map((row) => (
                <Chip key={str(row.id)} on={staffIds.includes(str(row.id))} onClick={() => toggleStaff(str(row.id))}>
                  {str(row.name, "Staff")}
                </Chip>
              ))}
            </Chips>
            {!staff.length && <Banner>Pehle staff profile banayein.</Banner>}
          </div>
          <div className="ko-field">
            <span>Kaam ka type</span>
            <Chips>
              {TASK_TYPES.map(([id, label]) => (
                <Chip key={id} on={taskType === id} onClick={() => setTaskType(id)}>
                  {label}
                </Chip>
              ))}
            </Chips>
          </div>
          <Field label="Title">
            <TextInput value={title} placeholder="Kya karna hai" onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field label="Area / dukaan">
            <TextInput value={shop} placeholder="Area ya dukaan" onChange={(e) => setShop(e.target.value)} />
          </Field>
          {showTarget && (
            <Field label="Kitne">
              <TextInput inputMode="numeric" value={target} placeholder="Target" onChange={(e) => setTarget(e.target.value)} />
            </Field>
          )}
          <Field label="Note">
            <TextArea value={noteText} placeholder="Staff ko dikhega" onChange={(e) => setNoteText(e.target.value)} />
          </Field>
          <Chips>
            {DUE.map((item) => (
              <Chip key={item} on={due === item} onClick={() => setDue(item)}>
                {item}
              </Chip>
            ))}
            <Chip on={urgent} onClick={() => setUrgent((value) => !value)}>
              Urgent
            </Chip>
          </Chips>
          <Btn tone="orange" disabled={busy === "task"} onClick={() => void sendTasks()}>
            {busy === "task" ? "Bhej rahe hain…" : "Task bhejein"}
          </Btn>
        </Panel>
      </div>
      <Panel title={board.source === "desk" ? "Leaderboard — desk items" : "Leaderboard — tasks"}>
        <DeskTable
          empty="Abhi ginti ke liye koi entry nahi"
          rows={board.rows as unknown as Record<string, unknown>[]}
          rowKey={(row) => str(row.id)}
          columns={[
            { key: "name", label: "Staff" },
            { key: "count", label: "Ginti" },
            ...(board.hasKind ? [{ key: "kinds", label: "Kind" }] : []),
          ]}
        />
      </Panel>
      <Panel title="Shak">
        {fraud.length === 0 ? (
          <div className="ko-empty">Koi shak wali entry nahi</div>
        ) : (
          <>
          <Banner>Theek approve karta hai. Rok do pending item ko reject karta hai.</Banner>
          <DeskTable
            rows={fraud}
            rowKey={(row, index) => str(row.id, String(index))}
            columns={[
              { key: "title", label: "Entry", render: (row) => str(row.title, "Item") },
              { key: "staff_name", label: "Staff", render: (row) => str(row.staff_name, "—") },
              {
                key: "why",
                label: "Wajah",
                render: (row) => (isFlagged(row) ? str(row.status) : "duplicate"),
              },
              {
                key: "action",
                label: "",
                render: (row) => (
                  <div style={{ display: "flex", gap: 6 }}>
                    <Btn tone="ok" disabled={!str(row.id) || busy === str(row.id)} onClick={() => void approve(str(row.id))}>
                      Theek
                    </Btn>
                    <Btn
                      tone="no"
                      disabled={!str(row.id) || busy === str(row.id)}
                      onClick={() => {
                        const id = str(row.id);
                        if (!id || !window.confirm("Is entry ko rokna hai?")) return;
                        setBusy(id);
                        void apiFetch(`/v1/admin/staff/desk/${id}/reject`, { method: "POST", body: "{}" })
                          .then(async () => {
                            setNote({ tone: "ok", text: "Rok diya" });
                            await qc.invalidateQueries({ queryKey: ["admin-staff-desk"] });
                          })
                          .catch((error: unknown) => setNote({ tone: "bad", text: error instanceof Error ? error.message : "Reject nahi hua" }))
                          .finally(() => setBusy(""));
                      }}
                    >
                      Rok do
                    </Btn>
                  </div>
                ),
              },
            ]}
          />
          </>
        )}
      </Panel>
    </div>
  );
}
