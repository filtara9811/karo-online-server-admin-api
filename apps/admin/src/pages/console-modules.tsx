import { useMemo, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, asRecord, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { GoldButton, GoldCard, PageHeader } from "@/components/admin/AdminLayout";

function money(v: unknown) {
  const n = Number(v);
  if (!Number.isFinite(n)) return "—";
  return `₹${n.toLocaleString("en-IN")}`;
}

function when(v: unknown) {
  if (!v) return "—";
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime())) return String(v);
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

function Chip({ on, children, onClick }: { on?: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-3 py-1.5 text-[12.5px] font-bold ${on ? "bg-[#16151d] text-white border-[#16151d]" : "bg-white border-[#E1E2EA] text-[#3a3946]"}`}
    >
      {children}
    </button>
  );
}

function Table({ columns, rows }: { columns: { key: string; label: string }[]; rows: Record<string, unknown>[] }) {
  if (!rows.length) {
    return <GoldCard className="p-10 text-center text-sm font-semibold text-[#7b7a88]">Nothing in this list yet.</GoldCard>;
  }
  return (
    <div className="overflow-x-auto rounded-2xl border border-[#E8E9EF] bg-white">
      <table className="w-full text-[13px]">
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.key} className="text-left text-[11px] tracking-wide text-[#7b7a88] font-extrabold px-3 py-2.5 bg-[#FAFAFC] border-b border-[#E8E9EF] whitespace-nowrap">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={str(r.id, String(i))} className="hover:bg-[#FCFBF8]">
              {columns.map((c) => (
                <td key={c.key} className="px-3 py-2.5 border-b border-[#F1F1F5] align-middle font-semibold">
                  {c.key === "created_at" || c.key.endsWith("_at") ? when(r[c.key]) : str(r[c.key], "—")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function DataCenterPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") === "customers" ? "customers" : "vendors";
  const initialQ = params.get("q") ?? "";
  const [q, setQ] = useState(initialQ);
  const [blockedOnly, setBlockedOnly] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const qc = useQueryClient();

  const vendors = useQuery({
    queryKey: ["admin-vendors"],
    queryFn: async () => asList(await apiFetch("/v1/admin/vendors")),
  });
  const customers = useQuery({
    queryKey: ["admin-customers"],
    queryFn: async () => asList(await apiFetch("/v1/admin/customers")),
  });

  const source = tab === "vendors" ? vendors.data ?? [] : customers.data ?? [];
  const rows = useMemo(() => {
    const s = q.trim().toLowerCase();
    return source.filter((r) => {
      if (blockedOnly && !r.is_blocked && r.status !== "blocked") return false;
      if (!s) return true;
      return Object.values(r).some((v) => String(v ?? "").toLowerCase().includes(s));
    });
  }, [source, q, blockedOnly]);

  const err = tab === "vendors" ? vendors.error : customers.error;

  async function act(path: string, body: unknown, ok: string) {
    setMsg(null);
    try {
      await apiFetch(path, { method: "POST", body: JSON.stringify(body) });
      setMsg(ok);
      await qc.invalidateQueries({ queryKey: ["admin-vendors"] });
      await qc.invalidateQueries({ queryKey: ["admin-customers"] });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Action failed");
    }
  }

  function exportCsv() {
    const keys = tab === "vendors"
      ? ["business_name", "owner_name", "phone", "email", "trade", "gst"]
      : ["name", "phone", "email", "address", "support_code"];
    const lines = [keys.join(",")].concat(
      rows.map((r) => keys.map((k) => `"${String(r[k] ?? "").replace(/"/g, '""')}"`).join(",")),
    );
    const blob = new Blob([lines.join("\n")], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${tab}.csv`;
    a.click();
  }

  return (
    <>
      <PageHeader title="Data Center" subtitle={`${rows.length.toLocaleString("en-IN")} ${tab} in this view`} />
      <div className="flex flex-wrap gap-2 mb-3">
        <Chip on={tab === "vendors"} onClick={() => setParams({ tab: "vendors", q })}>Vendors {vendors.data ? `(${vendors.data.length})` : ""}</Chip>
        <Chip on={tab === "customers"} onClick={() => setParams({ tab: "customers", q })}>Customers {customers.data ? `(${customers.data.length})` : ""}</Chip>
        <Chip on={blockedOnly} onClick={() => setBlockedOnly((v) => !v)}>Blocked only</Chip>
        <button type="button" onClick={exportCsv} className="ml-auto rounded-full border border-[#E1E2EA] bg-white px-3 py-1.5 text-[12.5px] font-bold">Excel</button>
      </div>
      <GoldCard className="p-3 mb-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={tab === "vendors" ? "Shop, owner, phone, GST…" : "Name, phone, email…"}
          className="admin-input"
        />
      </GoldCard>
      {err && <div className="mb-3"><ErrorBanner message={err instanceof Error ? err.message : "Load failed"} /></div>}
      {msg && <p className="mb-3 text-sm font-bold text-[#0a7a48]">{msg}</p>}
      <div className="space-y-2">
        {rows.slice(0, 80).map((r) => {
          const id = str(r.user_id ?? r.id);
          const name = str(r.business_name || r.owner_name || r.name, "Unnamed");
          const blocked = Boolean(r.is_blocked) || r.status === "blocked";
          return (
            <GoldCard key={str(r.id, id)} className="p-3 flex flex-wrap items-center gap-3">
              <div className="h-10 w-10 rounded-xl bg-[#FFF1DE] grid place-items-center font-extrabold">{name.slice(0, 1).toUpperCase()}</div>
              <div className="flex-1 min-w-[180px]">
                <b className="block">{name}</b>
                <small className="text-[#7b7a88] font-semibold">{str(r.phone || r.whatsapp || r.email, "—")} · {str(r.trade || r.address || r.city, "")}</small>
              </div>
              <span className={`text-[11px] font-extrabold rounded-full px-2 py-1 ${blocked ? "bg-[#FDECEC] text-[#C02A2F]" : "bg-[#E8F6EE] text-[#0a7a48]"}`}>
                {blocked ? "Blocked" : "Active"}
              </span>
              {tab === "vendors" && id && (
                <>
                  <GoldButton size="sm" onClick={() => act(`/v1/admin/vendors/${id}/approval`, { approved: true }, `${name} approved`)}>Approve</GoldButton>
                  <GoldButton size="sm" variant="outline" onClick={() => act(`/v1/admin/vendors/${id}/approval`, { approved: false }, `${name} set to not approved`)}>Hold</GoldButton>
                </>
              )}
              {id && (
                <GoldButton size="sm" variant={blocked ? "outline" : "danger"} onClick={() => act(`/v1/admin/users/${id}/block`, { blocked: !blocked }, blocked ? "Unblocked" : "Blocked")}>
                  {blocked ? "Unblock" : "Block"}
                </GoldButton>
              )}
            </GoldCard>
          );
        })}
      </div>
    </>
  );
}

export function OrdersPage() {
  const [tab, setTab] = useState<"orders" | "leads">("orders");
  const orders = useQuery({
    queryKey: ["admin-table", "shop_orders"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/shop_orders")),
  });
  const leads = useQuery({
    queryKey: ["admin-leads-list"],
    queryFn: async () => asList(await apiFetch("/v1/admin/leads")),
  });
  const rows = tab === "orders" ? orders.data ?? [] : leads.data ?? [];
  const err = tab === "orders" ? orders.error : leads.error;
  const cols = rows[0]
    ? Object.keys(rows[0]).filter((k) => !/password|secret|metadata/i.test(k)).slice(0, 6).map((key) => ({ key, label: key.replace(/_/g, " ") }))
    : [];

  return (
    <>
      <PageHeader
        title="Orders & Leads"
        subtitle="Shop orders and Quick Service leads"
        action={<Link to="/leads" className="text-[13px] font-extrabold text-[#C2540A]">Open lead radar</Link>}
      />
      <div className="flex gap-2 mb-3">
        <Chip on={tab === "orders"} onClick={() => setTab("orders")}>Orders {orders.data ? `(${orders.data.length})` : ""}</Chip>
        <Chip on={tab === "leads"} onClick={() => setTab("leads")}>Leads {leads.data ? `(${leads.data.length})` : ""}</Chip>
      </div>
      {err && <div className="mb-3"><ErrorBanner message={err instanceof Error ? err.message : "Load failed"} /></div>}
      <Table columns={cols} rows={rows.slice(0, 100)} />
    </>
  );
}

export function PayoutsPage() {
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const wallet = useQuery({
    queryKey: ["wallet-requests"],
    queryFn: async () => {
      const raw = asRecord(await apiFetch("/v1/admin/wallet-requests?status=all"));
      return Array.isArray(raw.requests) ? (raw.requests as Record<string, unknown>[]) : asList(raw);
    },
  });
  const staff = useQuery({
    queryKey: ["admin-staff-withdrawals"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff/withdrawals")),
  });

  async function decide(path: string, ok: string) {
    setMsg(null);
    try {
      await apiFetch(path, { method: "POST", body: JSON.stringify({}) });
      setMsg(ok);
      await qc.invalidateQueries({ queryKey: ["wallet-requests"] });
      await qc.invalidateQueries({ queryKey: ["admin-staff-withdrawals"] });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not update");
    }
  }

  const pendingWallet = (wallet.data ?? []).filter((r) => str(r.status) === "pending");

  return (
    <>
      <PageHeader title="Payments & Payouts" subtitle="Vendor wallet credits and staff withdrawals" action={<Link to="/payments" className="text-[13px] font-extrabold text-[#C2540A]">Gateways</Link>} />
      {msg && <p className="mb-3 text-sm font-bold">{msg}</p>}
      {(wallet.error || staff.error) && (
        <div className="mb-3"><ErrorBanner message={(wallet.error || staff.error) instanceof Error ? ((wallet.error || staff.error) as Error).message : "Load failed"} /></div>
      )}
      <div className="grid sm:grid-cols-3 gap-3 mb-4">
        <GoldCard className="p-4"><small className="text-[#7b7a88] font-bold">Pending wallet</small><b className="block text-2xl">{pendingWallet.length}</b></GoldCard>
        <GoldCard className="p-4"><small className="text-[#7b7a88] font-bold">Wallet rows</small><b className="block text-2xl">{wallet.data?.length ?? 0}</b></GoldCard>
        <GoldCard className="p-4"><small className="text-[#7b7a88] font-bold">Staff withdrawals</small><b className="block text-2xl">{staff.data?.length ?? 0}</b></GoldCard>
      </div>
      <h3 className="font-extrabold mb-2">Vendor wallet requests</h3>
      <div className="space-y-2 mb-6">
        {(wallet.data ?? []).slice(0, 40).map((r) => (
          <GoldCard key={str(r.id)} className="p-3 flex flex-wrap items-center gap-3">
            <div className="flex-1 min-w-[180px]">
              <b>{str(r.business_name || r.owner_name, "Vendor")}</b>
              <small className="block text-[#7b7a88] font-semibold">{money(r.amount ?? r.amount_inr)} · {str(r.status)} · {when(r.created_at)}</small>
            </div>
            {str(r.status) === "pending" && (
              <>
                <GoldButton size="sm" onClick={() => decide(`/v1/admin/wallet-requests/${str(r.id)}/approve`, "Approved")}>Pay</GoldButton>
                <GoldButton size="sm" variant="danger" onClick={() => decide(`/v1/admin/wallet-requests/${str(r.id)}/reject`, "Rejected")}>Reject</GoldButton>
              </>
            )}
          </GoldCard>
        ))}
        {!wallet.isLoading && !(wallet.data ?? []).length && <GoldCard className="p-8 text-center text-sm font-semibold text-[#7b7a88]">No wallet requests.</GoldCard>}
      </div>
      <h3 className="font-extrabold mb-2">Staff withdrawals</h3>
      <div className="space-y-2">
        {(staff.data ?? []).map((r) => (
          <GoldCard key={str(r.id)} className="p-3 flex flex-wrap items-center gap-3">
            <div className="flex-1">
              <b>{str(r.staff_name, "Staff")}</b>
              <small className="block text-[#7b7a88] font-semibold">{money(r.amount ?? r.amount_inr)} · {str(r.status)} · {str(r.upi || r.phone)}</small>
            </div>
            {str(r.status) === "pending" && (
              <>
                <GoldButton size="sm" onClick={() => decide(`/v1/admin/staff/withdrawals/${str(r.id)}/paid`, "Marked paid")}>Send</GoldButton>
                <GoldButton size="sm" variant="danger" onClick={() => decide(`/v1/admin/staff/withdrawals/${str(r.id)}/rejected`, "Rejected")}>Reject</GoldButton>
              </>
            )}
          </GoldCard>
        ))}
      </div>
    </>
  );
}

export function AdsPage() {
  const offers = useQuery({
    queryKey: ["admin-table", "web_offers"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/web_offers")),
  });
  const banners = useQuery({
    queryKey: ["admin-table", "referral_banners"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/referral_banners")),
  });
  return (
    <>
      <PageHeader title="Ads & Banners" subtitle="Offers and referral banners already saved for the apps" action={<Link to="/home-content" className="text-[13px] font-extrabold text-[#C2540A]">Home content</Link>} />
      {(offers.error || banners.error) && <div className="mb-3"><ErrorBanner message="Could not load ads." /></div>}
      <h3 className="font-extrabold mb-2">Offers ({offers.data?.length ?? 0})</h3>
      <div className="grid sm:grid-cols-2 gap-3 mb-5">
        {(offers.data ?? []).slice(0, 12).map((r) => (
          <GoldCard key={str(r.id)} className="p-4">
            <b className="block">{str(r.title || r.name, "Offer")}</b>
            <p className="text-sm text-[#5b5a68] font-semibold mt-1">{str(r.subtitle || r.description || r.body, "")}</p>
          </GoldCard>
        ))}
        {!offers.isLoading && !(offers.data ?? []).length && <GoldCard className="p-8 text-sm font-semibold text-[#7b7a88]">No offers yet. Add them from Website CMS → Offers.</GoldCard>}
      </div>
      <h3 className="font-extrabold mb-2">Referral banners ({banners.data?.length ?? 0})</h3>
      <div className="space-y-2">
        {(banners.data ?? []).slice(0, 12).map((r) => (
          <GoldCard key={str(r.id)} className="p-3"><b>{str(r.title || r.name, "Banner")}</b><small className="block text-[#7b7a88]">{str(r.image_url || r.status)}</small></GoldCard>
        ))}
      </div>
    </>
  );
}

export function BroadcastPage() {
  const qc = useQueryClient();
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [audience, setAudience] = useState("customers");
  const [msg, setMsg] = useState<string | null>(null);
  const list = useQuery({
    queryKey: ["admin-table", "notification_campaigns"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/notification_campaigns")),
  });

  async function send() {
    setMsg(null);
    if (title.trim().length < 2 || message.trim().length < 2) {
      setMsg("Add a title and a message.");
      return;
    }
    try {
      await apiFetch("/v1/admin/table/notification_campaigns", {
        method: "POST",
        body: JSON.stringify({ title: title.trim(), message: message.trim(), body: message.trim(), audience, status: "draft" }),
      });
      setTitle("");
      setMessage("");
      setMsg("Saved as a draft campaign.");
      await qc.invalidateQueries({ queryKey: ["admin-table", "notification_campaigns"] });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Save failed");
    }
  }

  return (
    <>
      <PageHeader title="Broadcast" subtitle="Push and campaign drafts" />
      <div className="grid lg:grid-cols-2 gap-3">
        <GoldCard className="p-4 space-y-3">
          <div className="flex flex-wrap gap-2">
            {["customers", "vendors", "staff"].map((a) => (
              <Chip key={a} on={audience === a} onClick={() => setAudience(a)}>{a}</Chip>
            ))}
          </div>
          <input className="admin-input" placeholder="Title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <textarea className="admin-input min-h-24" placeholder="Message" value={message} onChange={(e) => setMessage(e.target.value)} />
          <GoldButton onClick={send}>Save campaign</GoldButton>
          {msg && <p className="text-sm font-bold">{msg}</p>}
        </GoldCard>
        <GoldCard className="p-4">
          <h3 className="font-extrabold mb-2">Saved campaigns</h3>
          {list.error && <ErrorBanner message={list.error instanceof Error ? list.error.message : "Load failed"} />}
          <div className="space-y-2">
            {(list.data ?? []).slice(0, 20).map((r) => (
              <div key={str(r.id)} className="border-b border-[#F1F1F5] py-2">
                <b>{str(r.title || r.name, "Campaign")}</b>
                <small className="block text-[#7b7a88] font-semibold">{str(r.audience || r.status)} · {when(r.created_at)}</small>
              </div>
            ))}
            {!list.isLoading && !(list.data ?? []).length && <p className="text-sm font-semibold text-[#7b7a88]">No campaigns yet.</p>}
          </div>
        </GoldCard>
      </div>
    </>
  );
}

export function StickerHubPage() {
  const qc = useQueryClient();
  const [staffId, setStaffId] = useState("");
  const [count, setCount] = useState("10");
  const [msg, setMsg] = useState<string | null>(null);
  const assets = useQuery({
    queryKey: ["admin-table", "qr_assets"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/qr_assets")),
  });
  const batches = useQuery({
    queryKey: ["admin-table", "qr_batches"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/qr_batches")),
  });
  const requests = useQuery({
    queryKey: ["admin-staff-qr"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff/qr-requests")),
  });
  const staff = useQuery({
    queryKey: ["admin-staff"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff")),
  });

  async function issue() {
    setMsg(null);
    const n = Math.max(1, Math.min(40, Number(count) || 0));
    if (!staffId) {
      setMsg("Choose a staff member.");
      return;
    }
    try {
      await apiFetch("/v1/admin/staff/qr-stock", { method: "POST", body: JSON.stringify({ staff_id: staffId, count: n }) });
      setMsg(`Issued ${n} stickers.`);
      await qc.invalidateQueries({ queryKey: ["admin-table", "qr_assets"] });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Could not issue stickers");
    }
  }

  return (
    <>
      <PageHeader title="QR Sticker Hub" subtitle="Office stock, print batches, and stickers given to staff" action={<Link to="/qr-assets" className="text-[13px] font-extrabold text-[#C2540A]">Print table</Link>} />
      <div className="grid sm:grid-cols-3 gap-3 mb-4">
        <GoldCard className="p-4"><small className="font-bold text-[#7b7a88]">Assets</small><b className="block text-2xl">{assets.data?.length ?? 0}</b></GoldCard>
        <GoldCard className="p-4"><small className="font-bold text-[#7b7a88]">Print batches</small><b className="block text-2xl">{batches.data?.length ?? 0}</b></GoldCard>
        <GoldCard className="p-4"><small className="font-bold text-[#7b7a88]">Staff requests</small><b className="block text-2xl">{requests.data?.length ?? 0}</b></GoldCard>
      </div>
      <GoldCard className="p-4 mb-4 space-y-3">
        <h3 className="font-extrabold">Give blank stickers to staff</h3>
        <select className="admin-input" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
          <option value="">Choose staff</option>
          {(staff.data ?? []).map((s) => (
            <option key={str(s.id)} value={str(s.id)}>{str(s.name, "Staff")} · {str(s.zone || s.phone)}</option>
          ))}
        </select>
        <input className="admin-input" inputMode="numeric" value={count} onChange={(e) => setCount(e.target.value)} />
        <GoldButton onClick={issue}>Issue stickers</GoldButton>
        {msg && <p className="text-sm font-bold">{msg}</p>}
      </GoldCard>
      <h3 className="font-extrabold mb-2">Pending print requests</h3>
      <div className="space-y-2">
        {(requests.data ?? []).map((r) => (
          <GoldCard key={str(r.id)} className="p-3">
            <b>{str(r.staff_name, "Staff")}</b>
            <small className="block text-[#7b7a88] font-semibold">{str(r.status)} · {when(r.created_at)}</small>
          </GoldCard>
        ))}
        {!requests.isLoading && !(requests.data ?? []).length && <p className="text-sm font-semibold text-[#7b7a88]">No open print requests.</p>}
      </div>
    </>
  );
}

const HUB = [
  ["SMS / OTP", "Login and order SMS", "/sms"],
  ["WhatsApp", "Bills, reminders, OTP", "/whatsapp"],
  ["Payments", "Customer pay and vendor plan", "/payments"],
  ["Cashfree", "UPI and subscriptions", "/cashfree"],
  ["Maps", "Shop pin and directions", "/maps"],
  ["Firebase", "Push notifications", "/firebase"],
  ["KYC", "Aadhaar, PAN, GST, bank", "/kyc"],
  ["Delivery", "Courier gateways", "/logistics"],
  ["Voice", "Calls and voice", "/communication"],
  ["Media keys", "Instagram and Pinterest keys", "/api-keys"],
] as const;

export function ApiHubPage() {
  return (
    <>
      <PageHeader title="API Hub" subtitle="Each service has its own setup page. Keys stay on the server." />
      <div className="grid sm:grid-cols-2 gap-3">
        {HUB.map(([name, why, to]) => (
          <Link key={to} to={to} className="bg-white border border-[#E8E9EF] rounded-2xl p-4 hover:border-[#F7C99A]">
            <b className="block">{name}</b>
            <small className="text-[#7b7a88] font-semibold">{why}</small>
            <span className="block mt-2 text-[12px] font-extrabold text-[#C2540A]">Open setup</span>
          </Link>
        ))}
      </div>
    </>
  );
}

export function AppHealthPage() {
  const [tab, setTab] = useState("open");
  const q = useQuery({
    queryKey: ["admin-table", "feedback_reports"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/feedback_reports")),
  });
  const rows = (q.data ?? []).filter((r) => {
    const status = str(r.status, "open");
    if (tab === "all") return true;
    if (tab === "open") return status !== "resolved" && status !== "closed" && status !== "fixed";
    return status === tab;
  });
  return (
    <>
      <PageHeader title="App Health" subtitle="Crashes and customer problem reports land in feedback" action={<Link to="/feedback" className="text-[13px] font-extrabold text-[#C2540A]">Support desk</Link>} />
      <div className="flex gap-2 mb-3">
        {["open", "resolved", "all"].map((t) => (
          <Chip key={t} on={tab === t} onClick={() => setTab(t)}>{t}</Chip>
        ))}
      </div>
      {q.error && <ErrorBanner message={q.error instanceof Error ? q.error.message : "Load failed"} />}
      <div className="space-y-2">
        {rows.slice(0, 40).map((r) => (
          <GoldCard key={str(r.id)} className="p-3">
            <div className="flex justify-between gap-3">
              <b>{str(r.page_title || r.message, "Report").slice(0, 80)}</b>
              <span className="text-[11px] font-extrabold rounded-full bg-[#FFF4D6] text-[#8a6200] px-2 py-1">{str(r.status, "open")}</span>
            </div>
            <p className="text-sm font-semibold text-[#3a3946] mt-1">{str(r.message)}</p>
            <small className="text-[#7b7a88] font-semibold">{str(r.reporter_role)} · {str(r.page_path)} · {when(r.created_at)}</small>
          </GoldCard>
        ))}
        {!q.isLoading && !rows.length && <GoldCard className="p-8 text-center text-sm font-semibold text-[#7b7a88]">No reports in this filter.</GoldCard>}
      </div>
    </>
  );
}

export function StaffOnboardingPage() {
  const qc = useQueryClient();
  const [msg, setMsg] = useState<string | null>(null);
  const desk = useQuery({
    queryKey: ["admin-staff-desk"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff/desk")),
  });
  const staff = useQuery({
    queryKey: ["admin-staff"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff")),
  });
  const [staffId, setStaffId] = useState("");
  const [title, setTitle] = useState("");
  const [taskType, setTaskType] = useState("onboard");
  const [shop, setShop] = useState("");

  async function approve(id: string) {
    setMsg(null);
    try {
      await apiFetch(`/v1/admin/staff/desk/${id}/approve`, { method: "POST", body: "{}" });
      setMsg("Approved.");
      await qc.invalidateQueries({ queryKey: ["admin-staff-desk"] });
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Approve failed");
    }
  }

  async function assign() {
    setMsg(null);
    if (!staffId || title.trim().length < 2) {
      setMsg("Choose staff and write the task.");
      return;
    }
    try {
      await apiFetch("/v1/admin/staff/tasks", {
        method: "POST",
        body: JSON.stringify({
          staff_id: staffId,
          title: title.trim(),
          task_type: taskType,
          shop_name: shop.trim() || undefined,
          due_label: "Aaj",
        }),
      });
      setTitle("");
      setShop("");
      setMsg("Task sent to that staff member.");
    } catch (e) {
      setMsg(e instanceof Error ? e.message : "Task failed");
    }
  }

  return (
    <>
      <PageHeader title="Staff onboarding" subtitle="Items waiting for approval, and tasks you assign" action={<Link to="/staff" className="text-[13px] font-extrabold text-[#C2540A]">Staff & roles</Link>} />
      {msg && <p className="mb-3 text-sm font-bold">{msg}</p>}
      {desk.error && <div className="mb-3"><ErrorBanner message={desk.error instanceof Error ? desk.error.message : "Desk failed"} /></div>}
      <div className="grid lg:grid-cols-2 gap-3">
        <div className="space-y-2">
          <h3 className="font-extrabold">Waiting ({desk.data?.length ?? 0})</h3>
          {(desk.data ?? []).map((r) => (
            <GoldCard key={str(r.id)} className="p-3 flex items-center gap-3">
              <div className="flex-1">
                <b>{str(r.title, "Item")}</b>
                <small className="block text-[#7b7a88] font-semibold">{str(r.staff_name)} · {str(r.kind)} · {when(r.created_at)}</small>
              </div>
              <GoldButton size="sm" onClick={() => approve(str(r.id))}>Approve</GoldButton>
            </GoldCard>
          ))}
          {!desk.isLoading && !(desk.data ?? []).length && <GoldCard className="p-8 text-sm font-semibold text-[#7b7a88]">Nothing waiting.</GoldCard>}
        </div>
        <GoldCard className="p-4 space-y-3 h-fit">
          <h3 className="font-extrabold">Assign a task</h3>
          <select className="admin-input" value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="">Staff</option>
            {(staff.data ?? []).map((s) => <option key={str(s.id)} value={str(s.id)}>{str(s.name, "Staff")}</option>)}
          </select>
          <div className="flex flex-wrap gap-2">
            {["onboard", "kyc", "standee", "call", "survey", "custom"].map((t) => (
              <Chip key={t} on={taskType === t} onClick={() => setTaskType(t)}>{t}</Chip>
            ))}
          </div>
          <input className="admin-input" placeholder="Task title" value={title} onChange={(e) => setTitle(e.target.value)} />
          <input className="admin-input" placeholder="Shop or area" value={shop} onChange={(e) => setShop(e.target.value)} />
          <GoldButton onClick={assign}>Send task</GoldButton>
        </GoldCard>
      </div>
    </>
  );
}

export function StaffMapPage() {
  const staff = useQuery({
    queryKey: ["admin-staff"],
    queryFn: async () => asList(await apiFetch("/v1/admin/staff")),
  });
  const zones = useMemo(() => {
    const map = new Map<string, Record<string, unknown>[]>();
    for (const s of staff.data ?? []) {
      const zone = str(s.zone || s.area || s.department, "No zone");
      map.set(zone, [...(map.get(zone) ?? []), s]);
    }
    return [...map.entries()];
  }, [staff.data]);

  return (
    <>
      <PageHeader title="Staff map" subtitle="Staff grouped by the zone saved on their profile" />
      {staff.error && <ErrorBanner message={staff.error instanceof Error ? staff.error.message : "Load failed"} />}
      <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
        {zones.map(([zone, people]) => (
          <GoldCard key={zone} className="p-4">
            <h3 className="font-extrabold mb-2">{zone} <span className="text-[#7b7a88] font-bold">{people.length}</span></h3>
            <div className="space-y-2">
              {people.map((p) => (
                <div key={str(p.id)} className="flex items-center gap-2">
                  <span className="h-8 w-8 rounded-full bg-[#1D4ED8] text-white text-xs font-extrabold grid place-items-center">
                    {str(p.name, "?").slice(0, 1).toUpperCase()}
                  </span>
                  <div>
                    <b className="block text-sm">{str(p.name, "Staff")}</b>
                    <small className="text-[#7b7a88] font-semibold">{str(p.role_label || p.designation || p.phone, "")}</small>
                  </div>
                </div>
              ))}
            </div>
          </GoldCard>
        ))}
      </div>
      {!staff.isLoading && !zones.length && <GoldCard className="p-8 text-sm font-semibold text-[#7b7a88]">No staff profiles yet. Add them from Staff & Roles.</GoldCard>}
    </>
  );
}
