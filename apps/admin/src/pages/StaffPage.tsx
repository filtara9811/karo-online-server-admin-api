import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, asRecord, bool, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import {
  Banner,
  Btn,
  Chip,
  Chips,
  DeskTable,
  Drawer,
  Field,
  Kpi,
  KpiGrid,
  Panel,
  Pill,
  TextArea,
  TextInput,
  Toggle,
  inr,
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

const MODULES: { key: string; label: string }[] = [
  { key: "Dashboard", label: "Dashboard" },
  { key: "Vendors approve", label: "Vendor manzoori" },
  { key: "Customers", label: "Customers" },
  { key: "Orders / Refund", label: "Orders / refund" },
  { key: "Payouts", label: "Payouts" },
  { key: "Ads approve", label: "Ads manzoori" },
  { key: "Broadcast", label: "Broadcast" },
  { key: "Staff & Roles", label: "Staff aur role" },
  { key: "Settings", label: "Settings" },
];

const CLOSED = new Set(["approved", "rejected", "done", "cancelled", "canceled", "closed"]);

function maskPhone(value: unknown) {
  let digits = str(value).replace(/\D/g, "");
  if (digits.length > 10 && digits.startsWith("91")) digits = digits.slice(2);
  if (digits.length < 6) return "—";
  return `${digits.slice(0, 2)}xxx ${digits.slice(-4)}`;
}

function roleText(role: string) {
  return role.toLowerCase() === "admin" ? "Admin" : role.replaceAll("_", " ");
}

function dutyCell(row: Record<string, unknown>) {
  if ("on_duty" in row && row.on_duty != null && row.on_duty !== "") {
    return <Pill tone={bool(row.on_duty) ? "ok" : "su"}>{bool(row.on_duty) ? "Duty par" : "Offline"}</Pill>;
  }
  if ("staff_status" in row && str(row.staff_status)) return <Pill tone="bl">{str(row.staff_status)}</Pill>;
  if ("status" in row && str(row.status)) return <Pill tone="su">{str(row.status)}</Pill>;
  return "—";
}

function readCells(value: Record<string, unknown>) {
  const saved = asRecord(value.cells ?? value);
  const next: Record<string, Record<string, boolean>> = {};
  for (const mod of MODULES) {
    const line = asRecord(saved[mod.key]);
    next[mod.key] = {};
    for (const [role, on] of Object.entries(line)) next[mod.key][role] = bool(on);
  }
  return next;
}

export default function StaffPage() {
  const qc = useQueryClient();
  const [q, setQ] = useState("");
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [zone, setZone] = useState("");
  const [role, setRole] = useState("Field Sales");
  const [drawer, setDrawer] = useState<null | "task" | "invite">(null);
  const [taskStaff, setTaskStaff] = useState<string[]>([]);
  const [taskType, setTaskType] = useState("onboard");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskShop, setTaskShop] = useState("");
  const [taskNote, setTaskNote] = useState("");
  const [taskTarget, setTaskTarget] = useState("");
  const [due, setDue] = useState<(typeof DUE)[number]>("Aaj");
  const [urgent, setUrgent] = useState(false);
  const [qrStaff, setQrStaff] = useState("");
  const [qrCount, setQrCount] = useState("10");
  const [ticketStaff, setTicketStaff] = useState("");
  const [ticketTitle, setTicketTitle] = useState("");
  const [ticketBody, setTicketBody] = useState("");
  const [ticketPhone, setTicketPhone] = useState("");
  const [cells, setCells] = useState<Record<string, Record<string, boolean>>>({});
  const [permReady, setPermReady] = useState(false);
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState<{ tone: "ok" | "bad"; text: string } | null>(null);

  const staffQ = useQuery({
    queryKey: ["admin-staff"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff")),
  });
  const tasksQ = useQuery({
    queryKey: ["admin-staff-tasks"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/staff_tasks")),
  });
  const qrReqQ = useQuery({
    queryKey: ["admin-staff-qr"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff/qr-requests")),
  });
  const deskQ = useQuery({
    queryKey: ["admin-staff-desk"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff/desk")),
  });
  const withdrawalsQ = useQuery({
    queryKey: ["admin-staff-withdrawals"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff/withdrawals")),
  });
  const rolesQ = useQuery({
    queryKey: ["admin-table", "user_roles"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/user_roles")),
  });
  const settingsQ = useQuery({
    queryKey: ["admin-table", "app_settings"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/app_settings")),
  });

  const staff = staffQ.data ?? [];
  const tasks = tasksQ.data ?? [];
  const roles = rolesQ.data ?? [];
  const showTarget = taskType === "onboard" || taskType === "standee" || taskType === "survey";

  const roleCols = useMemo(() => {
    const found = [...new Set(roles.map((row) => str(row.role).trim()).filter(Boolean))];
    const adminKey = found.find((item) => item.toLowerCase() === "admin") ?? "admin";
    return [adminKey, ...found.filter((item) => item !== adminKey)];
  }, [roles]);
  const adminKey = roleCols[0] ?? "admin";

  useEffect(() => {
    if (!settingsQ.isSuccess || permReady) return;
    const row = (settingsQ.data ?? []).find((item) => str(item.key) === "staff_permissions");
    setCells(readCells(row ? asRecord(row.value) : {}));
    setPermReady(true);
  }, [permReady, settingsQ.data, settingsQ.isSuccess]);

  const openByStaff = useMemo(() => {
    const map = new Map<string, number>();
    for (const task of tasks) {
      if (CLOSED.has(str(task.status).toLowerCase())) continue;
      const id = str(task.staff_id);
      if (!id) continue;
      map.set(id, (map.get(id) ?? 0) + 1);
    }
    return map;
  }, [tasks]);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return staff;
    return staff.filter((row) =>
      [row.name, row.email, row.phone, row.designation, row.department, row.role_label, row.zone, row.employee_code]
        .map((value) => str(value).toLowerCase())
        .some((value) => value.includes(needle)),
    );
  }, [q, staff]);

  const submitted = tasks.filter((row) => str(row.status) === "submitted");
  const pendingPay = (withdrawalsQ.data ?? []).filter((row) => str(row.status) === "pending");
  const err = staffQ.error || tasksQ.error || qrReqQ.error || deskQ.error || withdrawalsQ.error || rolesQ.error || settingsQ.error;

  function openTask(id: string) {
    setTaskStaff([id]);
    setDrawer("task");
    setNote(null);
  }

  function toggleTaskStaff(id: string) {
    setTaskStaff((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
  }

  async function grant() {
    setBusy("grant");
    setNote(null);
    try {
      const data = await apiFetch<{ staff?: { employee_code?: string; name?: string } }>("/v1/admin/staff/grant", {
        method: "POST",
        body: JSON.stringify({ phone, name, zone, role_label: role }),
      });
      setNote({
        tone: "ok",
        text: `Staff profile ban gaya${data.staff?.employee_code ? ` · ${data.staff.employee_code}` : ""}`,
      });
      setPhone("");
      setDrawer(null);
      await qc.invalidateQueries({ queryKey: ["admin-staff"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Staff grant nahi hua" });
    } finally {
      setBusy("");
    }
  }

  async function sendTasks() {
    const clean = taskTitle.trim().replace(/^URGENT:\s*/i, "");
    if (!taskStaff.length) {
      setNote({ tone: "bad", text: "Staff chunein" });
      return;
    }
    if (clean.length < 2) {
      setNote({ tone: "bad", text: "Kaam ka title likhein" });
      return;
    }
    const count = Math.floor(Number(taskTarget));
    setBusy("task");
    setNote(null);
    try {
      for (const id of taskStaff) {
        await apiFetch("/v1/admin/staff/tasks", {
          method: "POST",
          body: JSON.stringify({
            staff_id: id,
            title: urgent ? `URGENT: ${clean}` : clean,
            task_type: taskType,
            shop_name: taskShop.trim() || undefined,
            note: taskNote.trim() || undefined,
            due_label: due,
            target_count: showTarget && count > 0 ? Math.min(500, count) : undefined,
          }),
        });
      }
      setTaskTitle("");
      setTaskShop("");
      setTaskNote("");
      setTaskTarget("");
      setDrawer(null);
      setNote({
        tone: "ok",
        text:
          taskStaff.length > 1
            ? `${taskStaff.length} staff ko alag-alag task bheja — phone par Mere kaam me dikhega`
            : "Task phone par Mere kaam me dikhega",
      });
      await qc.invalidateQueries({ queryKey: ["admin-staff-tasks"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Task nahi gaya" });
    } finally {
      setBusy("");
    }
  }

  async function savePermissions() {
    setBusy("perm");
    setNote(null);
    const saved: Record<string, Record<string, boolean>> = {};
    for (const mod of MODULES) {
      saved[mod.key] = {};
      for (const roleName of roleCols) {
        saved[mod.key][roleName] = roleName === adminKey ? true : bool(cells[mod.key]?.[roleName]);
      }
    }
    try {
      await apiFetch("/v1/admin/table/app_settings", {
        method: "POST",
        body: JSON.stringify({
          key: "staff_permissions",
          value: { modules: MODULES.map((mod) => mod.key), roles: roleCols, cells: saved },
        }),
      });
      setCells(saved);
      setNote({ tone: "ok", text: "Permissions save ho gayi" });
      await qc.invalidateQueries({ queryKey: ["admin-table", "app_settings"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Permissions save nahi hui" });
    } finally {
      setBusy("");
    }
  }

  async function issueQr() {
    const n = Math.floor(Number(qrCount));
    if (!qrStaff) {
      setNote({ tone: "bad", text: "Pehle staff chunein" });
      return;
    }
    if (!Number.isFinite(n) || n < 1 || n > 40) {
      setNote({ tone: "bad", text: "Kitne sticker, 1 se 40" });
      return;
    }
    setBusy("qr");
    setNote(null);
    try {
      const data = await apiFetch<{ codes?: string[] }>("/v1/admin/staff/qr-stock", {
        method: "POST",
        body: JSON.stringify({ staff_id: qrStaff, count: n }),
      });
      setNote({ tone: "ok", text: `${data.codes?.length ?? n} khaali QR de diye` });
      await qc.invalidateQueries({ queryKey: ["admin-staff-qr"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "QR nahi diya" });
    } finally {
      setBusy("");
    }
  }

  async function approveDesk(id: string) {
    setBusy(id);
    setNote(null);
    try {
      await apiFetch(`/v1/admin/staff/desk/${id}/approve`, { method: "POST" });
      setNote({ tone: "ok", text: "Desk item approve ho gaya" });
      await qc.invalidateQueries({ queryKey: ["admin-staff-desk"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Approve nahi hua" });
    } finally {
      setBusy("");
    }
  }

  async function reviewTask(id: string, approved: boolean) {
    const ok = window.confirm(approved ? "Approve karke payment mark karein?" : "Is task ko reject karein?");
    if (!ok) return;
    setBusy(id);
    setNote(null);
    try {
      await apiFetch(`/v1/admin/staff/tasks/${id}/review`, {
        method: "POST",
        body: JSON.stringify({ approved }),
      });
      setNote({ tone: "ok", text: approved ? "Task approve ho gaya" : "Task reject ho gaya" });
      await qc.invalidateQueries({ queryKey: ["admin-staff-tasks"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Review nahi hua" });
    } finally {
      setBusy("");
    }
  }

  async function withdrawal(id: string, action: "paid" | "rejected") {
    const ok = window.confirm(action === "paid" ? "Ise paid mark karein?" : "Is withdrawal ko reject karein?");
    if (!ok) return;
    setBusy(id);
    setNote(null);
    try {
      await apiFetch(`/v1/admin/staff/withdrawals/${id}/${action}`, { method: "POST" });
      setNote({ tone: "ok", text: action === "paid" ? "Paid mark ho gaya" : "Withdrawal reject ho gaya" });
      await qc.invalidateQueries({ queryKey: ["admin-staff-withdrawals"] });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Withdrawal update nahi hua" });
    } finally {
      setBusy("");
    }
  }

  async function sendTicket() {
    if (!ticketStaff || ticketTitle.trim().length < 2) {
      setNote({ tone: "bad", text: "Staff chunein aur ticket ka title likhein" });
      return;
    }
    setBusy("ticket");
    setNote(null);
    try {
      await apiFetch("/v1/admin/staff/tickets", {
        method: "POST",
        body: JSON.stringify({
          staff_id: ticketStaff,
          title: ticketTitle.trim(),
          body: ticketBody.trim() || undefined,
          contact_phone: ticketPhone.trim() || undefined,
        }),
      });
      setTicketTitle("");
      setTicketBody("");
      setNote({ tone: "ok", text: "Ticket phone par Mere kaam me dikhega" });
    } catch (err) {
      setNote({ tone: "bad", text: err instanceof Error ? err.message : "Ticket nahi gaya" });
    } finally {
      setBusy("");
    }
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      {err && (
        <ErrorBanner
          message={err instanceof Error ? err.message : "Staff load nahi hua"}
          onRetry={() => {
            void staffQ.refetch();
            void tasksQ.refetch();
            void qrReqQ.refetch();
            void deskQ.refetch();
            void withdrawalsQ.refetch();
            void rolesQ.refetch();
            void settingsQ.refetch();
          }}
        />
      )}
      {note && drawer == null && <Banner tone={note.tone}>{note.text}</Banner>}
      <KpiGrid>
        <Kpi highlight label="Staff" value={staff.length} />
        <Kpi label="Khule kaam" value={tasksQ.isLoading ? "—" : [...openByStaff.values()].reduce((sum, n) => sum + n, 0)} />
        <Kpi label="Withdrawal pending" value={pendingPay.length} />
        <Kpi label="Desk intezar" value={(deskQ.data ?? []).length} />
      </KpiGrid>

      <Panel title="Team" aside={<Btn tone="orange" onClick={() => { setDrawer("invite"); setNote(null); }}>+ Staff jodein</Btn>}>
        <Field label="Staff dhoondhein">
          <TextInput value={q} placeholder="Naam, phone, role" onChange={(e) => setQ(e.target.value)} />
        </Field>
        {staffQ.isLoading ? (
          <Banner>Load ho raha hai…</Banner>
        ) : (
          <DeskTable
            empty={staff.length ? "Koi match nahi" : "Abhi koi staff nahi"}
            rows={filtered}
            rowKey={(row, index) => str(row.id, String(index))}
            columns={[
              {
                key: "name",
                label: "Staff",
                render: (row) => (
                  <div>
                    <b>{str(row.name, "Bina naam")}</b>
                    <small style={{ display: "block", color: "#7b7a88", fontWeight: 700 }}>
                      {[maskPhone(row.phone) !== "—" ? maskPhone(row.phone) : "", str(row.employee_code)].filter(Boolean).join(" · ") || "—"}
                    </small>
                  </div>
                ),
              },
              { key: "role", label: "Role", render: (row) => str(row.role_label || row.designation, "—") },
              { key: "zone", label: "Zone", render: (row) => str(row.zone, "—") },
              { key: "duty", label: "Aaj", render: (row) => dutyCell(row) },
              {
                key: "tasks",
                label: "Tasks",
                render: (row) => (tasksQ.isLoading || tasksQ.isError ? "—" : String(openByStaff.get(str(row.id)) ?? 0)),
              },
              {
                key: "action",
                label: "",
                render: (row) => (
                  <Btn onClick={() => openTask(str(row.id))}>Task / Role</Btn>
                ),
              },
            ]}
          />
        )}
      </Panel>

      <Panel
        title="Kaun kya kar sakta hai"
        aside={
          <Btn tone="dark" disabled={busy === "perm"} onClick={() => void savePermissions()}>
            {busy === "perm" ? "Save ho raha hai…" : "Save"}
          </Btn>
        }
      >
        <p className="ko-note">Toggle ke baad Save dabayein. Admin column hamesha on rahega.</p>
        <DeskTable
          rows={MODULES.map((mod) => ({ id: mod.key, label: mod.label }))}
          rowKey={(row) => str(row.id)}
          columns={[
            { key: "label", label: "Module" },
            ...roleCols.map((roleName) => ({
              key: roleName,
              label: roleText(roleName),
              render: (row: Record<string, unknown>) => {
                const mod = str(row.id);
                const locked = roleName === adminKey;
                const on = locked || bool(cells[mod]?.[roleName]);
                return (
                  <span style={locked ? { opacity: 0.6, pointerEvents: "none", display: "inline-block" } : undefined}>
                    <Toggle
                      on={on}
                      label={`${roleText(roleName)} ${str(row.label)}`}
                      onClick={() => {
                        if (locked) return;
                        setCells((prev) => ({
                          ...prev,
                          [mod]: { ...prev[mod], [roleName]: !bool(prev[mod]?.[roleName]) },
                        }));
                      }}
                    />
                  </span>
                );
              },
            })),
          ]}
        />
      </Panel>

      <Panel title="Jo role abhi lage hain">
        <DeskTable
          empty="Koi role assignment nahi"
          rows={roles}
          rowKey={(row, index) => str(row.id, String(index))}
          columns={[
            { key: "user_id", label: "User", render: (row) => str(row.user_id || row.email, "—") },
            { key: "role", label: "Role", render: (row) => <Pill tone="bl">{roleText(str(row.role, "—"))}</Pill> },
          ]}
        />
      </Panel>

      <Panel title="Category uploads">
        <DeskTable
          empty="Koi item intezar me nahi"
          rows={deskQ.data ?? []}
          rowKey={(row, index) => str(row.id, String(index))}
          columns={[
            { key: "title", label: "Kaam", render: (row) => str(row.title, "Item") },
            { key: "parent_name", label: "Parent", render: (row) => str(row.parent_name, "—") },
            { key: "staff_name", label: "Staff", render: (row) => str(row.staff_name, "—") },
            {
              key: "action",
              label: "",
              render: (row) => (
                <Btn tone="ok" disabled={busy === str(row.id)} onClick={() => void approveDesk(str(row.id))}>
                  Approve
                </Btn>
              ),
            },
          ]}
        />
      </Panel>

      <Panel title="Review ke intezar me">
        <DeskTable
          empty="Koi submitted task nahi"
          rows={submitted}
          rowKey={(row, index) => str(row.id, String(index))}
          columns={[
            { key: "title", label: "Task", render: (row) => str(row.title, "Task") },
            { key: "task_type", label: "Type", render: (row) => str(row.task_type, "—") },
            { key: "amount_inr", label: "Amount", render: (row) => inr(row.amount_inr) },
            {
              key: "action",
              label: "",
              render: (row) => (
                <span style={{ display: "inline-flex", gap: 6 }}>
                  <Btn tone="ok" disabled={busy === str(row.id)} onClick={() => void reviewTask(str(row.id), true)}>
                    Approve aur pay
                  </Btn>
                  <Btn tone="no" disabled={busy === str(row.id)} onClick={() => void reviewTask(str(row.id), false)}>
                    Reject
                  </Btn>
                </span>
              ),
            },
          ]}
        />
      </Panel>

      <Panel title="Staff withdrawals">
        <DeskTable
          empty="Koi withdrawal nahi"
          rows={withdrawalsQ.data ?? []}
          rowKey={(row, index) => str(row.id, String(index))}
          columns={[
            { key: "staff_name", label: "Staff", render: (row) => str(row.staff_name, "Staff") },
            { key: "amount_inr", label: "Raqam", render: (row) => inr(row.amount_inr) },
            { key: "upi_id", label: "UPI", render: (row) => str(row.upi_id, "—") },
            {
              key: "status",
              label: "Status",
              render: (row) => <Pill tone={str(row.status) === "paid" ? "ok" : str(row.status) === "rejected" ? "rj" : "pd"}>{str(row.status, "—")}</Pill>,
            },
            {
              key: "action",
              label: "",
              render: (row) =>
                str(row.status) === "pending" ? (
                  <span style={{ display: "inline-flex", gap: 6 }}>
                    <Btn tone="ok" disabled={busy === str(row.id)} onClick={() => void withdrawal(str(row.id), "paid")}>
                      Paid
                    </Btn>
                    <Btn tone="no" disabled={busy === str(row.id)} onClick={() => void withdrawal(str(row.id), "rejected")}>
                      Reject
                    </Btn>
                  </span>
                ) : (
                  "—"
                ),
            },
          ]}
        />
      </Panel>

      <div className="ko-grid-2">
        <Panel title="Khaali QR">
          <Field label="Staff">
            <select className="ko-in" value={qrStaff} onChange={(e) => setQrStaff(e.target.value)}>
              <option value="">Staff chunein</option>
              {staff.map((row) => (
                <option key={str(row.id)} value={str(row.id)}>
                  {str(row.name, "Staff")}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Kitne (1–40)">
            <TextInput inputMode="numeric" value={qrCount} onChange={(e) => setQrCount(e.target.value)} />
          </Field>
          <Btn disabled={busy === "qr"} onClick={() => void issueQr()}>
            {busy === "qr" ? "De rahe hain…" : "Is staff ko dein"}
          </Btn>
          <div style={{ marginTop: 12 }}>
            {(qrReqQ.data ?? []).map((row) => (
              <p key={str(row.id)} className="ko-note">
                {str(row.staff_name, "Staff")} ne aur standee maange · {when(row.created_at)}
              </p>
            ))}
            {!qrReqQ.isLoading && !(qrReqQ.data ?? []).length && <p className="ko-note">Koi QR request nahi</p>}
          </div>
        </Panel>
        <Panel title="Ticket dein">
          <Field label="Staff">
            <select className="ko-in" value={ticketStaff} onChange={(e) => setTicketStaff(e.target.value)}>
              <option value="">Staff chunein</option>
              {staff.map((row) => (
                <option key={`t-${str(row.id)}`} value={str(row.id)}>
                  {str(row.name, "Staff")}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Customer phone">
            <TextInput value={ticketPhone} placeholder="Call karna ho to number" onChange={(e) => setTicketPhone(e.target.value)} />
          </Field>
          <Field label="Title">
            <TextInput value={ticketTitle} onChange={(e) => setTicketTitle(e.target.value)} />
          </Field>
          <Field label="Kya hua">
            <TextInput value={ticketBody} onChange={(e) => setTicketBody(e.target.value)} />
          </Field>
          <Btn disabled={busy === "ticket"} onClick={() => void sendTicket()}>
            {busy === "ticket" ? "Bhej rahe hain…" : "Ticket bhejein"}
          </Btn>
        </Panel>
      </div>

      {drawer === "invite" && (
        <Drawer
          title="Staff jodein"
          subtitle="Pehle Karo login hona chahiye. Ye unki staff profile banata hai."
          onClose={() => setDrawer(null)}
          footer={
            <Btn tone="orange" disabled={busy === "grant"} onClick={() => void grant()}>
              {busy === "grant" ? "Save ho raha hai…" : "Staff profile banayein"}
            </Btn>
          }
        >
          {note && <Banner tone={note.tone}>{note.text}</Banner>}
          <Field label="Mobile">
            <TextInput value={phone} inputMode="tel" placeholder="10 ank" onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <Field label="Naam">
            <TextInput value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="Zone">
            <TextInput value={zone} placeholder="Area" onChange={(e) => setZone(e.target.value)} />
          </Field>
          <Field label="Role">
            <TextInput value={role} onChange={(e) => setRole(e.target.value)} />
          </Field>
        </Drawer>
      )}

      {drawer === "task" && (
        <Drawer
          title="Task / Role"
          subtitle="Ek se zyada staff chunein to har ek ko alag request jayegi."
          onClose={() => setDrawer(null)}
          footer={
            <Btn tone="orange" disabled={busy === "task"} onClick={() => void sendTasks()}>
              {busy === "task" ? "Bhej rahe hain…" : "Task bhejein"}
            </Btn>
          }
        >
          {note && <Banner tone={note.tone}>{note.text}</Banner>}
          <div className="ko-field">
            <span>Staff</span>
            <Chips>
              {staff.map((row) => (
                <Chip key={str(row.id)} on={taskStaff.includes(str(row.id))} onClick={() => toggleTaskStaff(str(row.id))}>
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
            <TextInput value={taskTitle} placeholder="Kya karna hai" onChange={(e) => setTaskTitle(e.target.value)} />
          </Field>
          <Field label="Area / dukaan">
            <TextInput value={taskShop} placeholder="Area ya dukaan" onChange={(e) => setTaskShop(e.target.value)} />
          </Field>
          {showTarget && (
            <Field label="Kitne">
              <TextInput inputMode="numeric" value={taskTarget} onChange={(e) => setTaskTarget(e.target.value)} />
            </Field>
          )}
          <Field label="Note">
            <TextArea value={taskNote} placeholder="Staff ko dikhega" onChange={(e) => setTaskNote(e.target.value)} />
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
