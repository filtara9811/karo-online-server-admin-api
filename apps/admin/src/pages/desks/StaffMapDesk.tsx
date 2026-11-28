import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, bool, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import {
  Banner,
  Btn,
  Chip,
  Chips,
  Drawer,
  Field,
  Kpi,
  KpiGrid,
  Panel,
  Pill,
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

function coord(value: unknown): number | null {
  if (value == null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function readPoint(row: Record<string, unknown>): { lat: number; lng: number } | null {
  const latKey = "latitude" in row ? "latitude" : "lat" in row ? "lat" : null;
  const lngKey = "longitude" in row ? "longitude" : "lng" in row ? "lng" : null;
  if (!latKey || !lngKey) return null;
  const lat = coord(row[latKey]);
  const lng = coord(row[lngKey]);
  if (lat == null || lng == null) return null;
  return { lat, lng };
}

function pinPercent(lat: number, lng: number): { left: number; top: number } | null {
  if (lat >= 0 && lat <= 100 && lng >= 0 && lng <= 100) return { left: lng, top: lat };
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { left: ((lng + 180) / 360) * 100, top: ((90 - lat) / 180) * 100 };
}

function maskPhone(value: unknown) {
  let digits = str(value).replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length < 6) return "—";
  return `${digits.slice(0, 2)}xxx ${digits.slice(-4)}`;
}

function statusTone(status: string): "ok" | "pd" | "rj" | "su" | "bl" {
  const s = status.toLowerCase();
  if (["approved", "done", "closed"].includes(s)) return "ok";
  if (["submitted", "pending", "assigned", "open"].includes(s)) return "pd";
  if (["rejected", "cancelled", "canceled"].includes(s)) return "rj";
  return "su";
}

export default function StaffMapDesk() {
  const qc = useQueryClient();
  const [selected, setSelected] = useState("");
  const [drawer, setDrawer] = useState(false);
  const [staffIds, setStaffIds] = useState<string[]>([]);
  const [taskType, setTaskType] = useState("onboard");
  const [title, setTitle] = useState("");
  const [shop, setShop] = useState("");
  const [target, setTarget] = useState("");
  const [noteText, setNoteText] = useState("");
  const [due, setDue] = useState<(typeof DUE)[number]>("Aaj");
  const [urgent, setUrgent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const staffQ = useQuery({
    queryKey: ["admin-staff"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff")),
  });
  const tasksQ = useQuery({
    queryKey: ["admin-staff-tasks"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/staff_tasks")),
  });

  const staff = staffQ.data ?? [];
  const showTarget = taskType === "onboard" || taskType === "standee" || taskType === "survey";
  const located = staff.flatMap((row) => {
    const point = readPoint(row);
    const pos = point ? pinPercent(point.lat, point.lng) : null;
    if (!point || !pos) return [];
    return [{ row, pos }];
  });
  const hasDuty = staff.some((row) => "on_duty" in row && row.on_duty != null && row.on_duty !== "");

  const zones = useMemo(() => {
    const map = new Map<string, Record<string, unknown>[]>();
    for (const row of staff) {
      const zone = str(row.zone).trim() || "Zone nahi";
      map.set(zone, [...(map.get(zone) ?? []), row]);
    }
    return [...map.entries()];
  }, [staff]);

  const person = staff.find((row) => str(row.id) === selected) ?? null;
  const timeline = (tasksQ.data ?? [])
    .filter((row) => str(row.staff_id) === selected)
    .slice()
    .sort((a, b) => new Date(str(b.created_at)).getTime() - new Date(str(a.created_at)).getTime());

  function openTask(id: string) {
    setSelected(id);
    setStaffIds([id]);
    setDrawer(true);
    setNote(null);
  }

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
    setBusy(true);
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
      setNoteText("");
      setTarget("");
      setDrawer(false);
      setNote({
        tone: "ok",
        text: staffIds.length > 1 ? `${staffIds.length} staff ko alag-alag task bheja` : "Task bhej diya",
      });
      await qc.invalidateQueries({ queryKey: ["admin-staff-tasks"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Task nahi gaya" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {(staffQ.error || tasksQ.error) && (
        <ErrorBanner
          message={staffQ.error instanceof Error ? staffQ.error.message : tasksQ.error instanceof Error ? tasksQ.error.message : "Map load nahi hua"}
          onRetry={() => {
            void staffQ.refetch();
            void tasksQ.refetch();
          }}
        />
      )}
      {note && !drawer && <Banner tone={note.tone}>{note.text}</Banner>}
      <KpiGrid>
        <Kpi highlight label="Staff" value={staff.length} />
        <Kpi label="Location mili" value={located.length} />
        <Kpi label="Bina location" value={Math.max(0, staff.length - located.length)} />
      </KpiGrid>
      <Panel title="Map">
        <div
          style={{
            position: "relative",
            height: 360,
            border: "1px solid #E8E9EF",
            borderRadius: 16,
            backgroundColor: "#F4F5F8",
            backgroundImage:
              "linear-gradient(#E8E9EF 1px, transparent 1px), linear-gradient(90deg, #E8E9EF 1px, transparent 1px)",
            backgroundSize: "40px 40px",
            overflow: "hidden",
          }}
        >
          {!located.length && (
            <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", padding: 24, textAlign: "center" }}>
              <b>Live pin tab dikhega jab phone location bhejega.</b>
            </div>
          )}
          {located.map(({ row, pos }) => {
            const id = str(row.id);
            const duty = "on_duty" in row && row.on_duty != null && row.on_duty !== "" ? bool(row.on_duty) : null;
            const on = selected === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSelected(id)}
                aria-label={str(row.name, "Staff")}
                style={{
                  position: "absolute",
                  left: `${pos.left}%`,
                  top: `${pos.top}%`,
                  transform: "translate(-50%, -100%)",
                  border: on ? "2px solid #16151d" : "0",
                  background: "transparent",
                  padding: 0,
                  cursor: "pointer",
                  textAlign: "center",
                }}
              >
                <span
                  style={{
                    width: 36,
                    height: 36,
                    borderRadius: "50%",
                    display: "grid",
                    placeItems: "center",
                    margin: "0 auto",
                    color: "#fff",
                    fontWeight: 800,
                    background: duty == null ? "#EE6A0D" : duty ? "#16A34A" : "#7b7a88",
                  }}
                >
                  {str(row.name, "?").slice(0, 1).toUpperCase()}
                </span>
                <small style={{ display: "block", fontWeight: 800, background: "#16151d", color: "#fff", borderRadius: 6, padding: "1px 6px" }}>
                  {str(row.name, "Staff").split(" ")[0]}
                </small>
              </button>
            );
          })}
        </div>
        {hasDuty && located.length > 0 && <p className="ko-note">Hara pin duty par hai. Slate pin offline hai.</p>}
      </Panel>
      {!staff.length && !staffQ.isLoading && <Banner>Abhi koi staff profile nahi.</Banner>}
      <div className="ko-grid-2">
        <Panel title="Zone">
          {!zones.length && <div className="ko-empty">Zone ke hisaab se koi staff nahi</div>}
          <div style={{ display: "grid", gap: 12 }}>
            {zones.map(([zone, people]) => (
              <div key={zone}>
                <b>
                  {zone} · {people.length}
                </b>
                <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
                  {people.map((row) => (
                    <button
                      key={str(row.id)}
                      type="button"
                      onClick={() => setSelected(str(row.id))}
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        gap: 8,
                        textAlign: "left",
                        border: selected === str(row.id) ? "1px solid #EE6A0D" : "1px solid #E8E9EF",
                        background: "#fff",
                        borderRadius: 12,
                        padding: "8px 10px",
                        cursor: "pointer",
                      }}
                    >
                      <span>
                        <b style={{ display: "block" }}>{str(row.name, "Bina naam")}</b>
                        <small style={{ color: "#7b7a88", fontWeight: 700 }}>{str(row.role_label, "—")}</small>
                      </span>
                      <small style={{ fontWeight: 800 }}>{maskPhone(row.phone)}</small>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Panel>
        <Panel
          title={person ? str(person.name, "Staff") : "Staff"}
          aside={
            person ? (
              <Btn
                tone="orange"
                onClick={() => openTask(str(person.id))}
              >
                Task do
              </Btn>
            ) : undefined
          }
        >
          {!person && <Banner>List ya pin se staff chunein.</Banner>}
          {person && (
            <>
              <p className="ko-note">
                Zone: {str(person.zone, "—")} · Phone: {maskPhone(person.phone)}
              </p>
              <div style={{ display: "grid", gap: 8 }}>
                {timeline.map((row) => (
                  <div key={str(row.id)} style={{ borderBottom: "1px solid #F1F1F5", paddingBottom: 8 }}>
                    <b>{str(row.title, "Kaam")}</b>
                    <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 4 }}>
                      {"status" in row ? <Pill tone={statusTone(str(row.status))}>{str(row.status, "—")}</Pill> : <span>—</span>}
                      <small style={{ color: "#7b7a88", fontWeight: 700 }}>{when(row.created_at)}</small>
                    </div>
                  </div>
                ))}
                {!timeline.length && <div className="ko-empty">Is staff ka koi kaam nahi</div>}
              </div>
            </>
          )}
        </Panel>
      </div>
      {drawer && (
        <Drawer
          title="Naya task"
          subtitle="Ek se zyada staff chunein to har ek ko alag request jayegi."
          onClose={() => setDrawer(false)}
          footer={
            <Btn tone="orange" disabled={busy} onClick={() => void sendTasks()}>
              {busy ? "Bhej rahe hain…" : "Task bhejein"}
            </Btn>
          }
        >
          {note && <Banner tone={note.tone}>{note.text}</Banner>}
          <div className="ko-field">
            <span>Staff</span>
            <Chips>
              {staff.map((row) => (
                <Chip key={str(row.id)} on={staffIds.includes(str(row.id))} onClick={() => toggleStaff(str(row.id))}>
                  {str(row.name, "Staff")}
                </Chip>
              ))}
            </Chips>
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
              <TextInput inputMode="numeric" value={target} onChange={(e) => setTarget(e.target.value)} />
            </Field>
          )}
          <Field label="Note">
            <TextArea value={noteText} onChange={(e) => setNoteText(e.target.value)} />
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
        </Drawer>
      )}
    </div>
  );
}
