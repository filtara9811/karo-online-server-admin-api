import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Crown,
  LayoutDashboard,
  Users,
  Store,
  FolderTree,
  Shield,
  CreditCard,
  MessageSquare,
  MessageCircle,
  Truck,
  Coins,
  FileText,
  Globe,
  Gift,
  Zap,
  Flame,
  Map as MapIcon,
  Bell,
  ShieldCheck,
  ClipboardList,
  Palette,
  Settings as SettingsIcon,
  LogOut,
  Menu,
  X,
  Loader2,
  QrCode,
  Search,
  KeyRound,
  Activity,
  Smartphone,
  UserCog,
  ScanLine,
  Video,
} from "lucide-react";
import { apiFetch, asList, asRecord, bool, extractRoles, isAdminRoles, str, type AdminMe } from "@/lib/api";
import { clearLocalSession, getLocalSession } from "@/lib/local-session";
import { ErrorBanner } from "./ErrorBanner";
import { FloatingPhoneMockup } from "./FloatingPhoneMockup";

type NavItem = { to: string; label: string; icon: typeof Crown; badge?: keyof BadgeMap };
type BadgeMap = { vendors: number; pay: number; ads: number; qr: number; support: number; health: number; onb: number };
type NavGroup = { title: string; items: NavItem[] };

const NAV_GROUPS: NavGroup[] = [
  {
    title: "Main",
    items: [
      { to: "/", label: "Dashboard", icon: LayoutDashboard },
      { to: "/data", label: "Data Center", icon: Search },
      { to: "/vendors", label: "Vendors", icon: Store, badge: "vendors" },
      { to: "/customers", label: "Customers", icon: Users },
      { to: "/orders", label: "Orders & Leads", icon: ClipboardList },
    ],
  },
  {
    title: "Paisa",
    items: [
      { to: "/payouts", label: "Payments & Payouts", icon: CreditCard, badge: "pay" },
      { to: "/ads", label: "Ads & Banners", icon: Palette, badge: "ads" },
      { to: "/coins", label: "Lead coins", icon: Coins },
      { to: "/payments", label: "Payment gateways", icon: Zap },
      { to: "/referrals", label: "Referrals", icon: Gift },
    ],
  },
  {
    title: "Platform",
    items: [
      { to: "/catalog", label: "Categories", icon: FolderTree },
      { to: "/broadcast", label: "Broadcast / Push", icon: Bell },
      { to: "/qr-assets", label: "QR Print Orders", icon: QrCode, badge: "qr" },
      { to: "/stickers", label: "QR Sticker Hub", icon: ScanLine },
      { to: "/feedback", label: "Support Tickets", icon: MessageSquare, badge: "support" },
      { to: "/api-hub", label: "API Hub", icon: KeyRound },
      { to: "/health", label: "App Health", icon: Activity, badge: "health" },
    ],
  },
  {
    title: "Team",
    items: [
      { to: "/staff-onboarding", label: "Staff onboarding", icon: UserCog, badge: "onb" },
      { to: "/staff", label: "Staff & Roles", icon: Shield },
      { to: "/staff-map", label: "Staff live map", icon: MapIcon },
      { to: "/settings", label: "Settings", icon: SettingsIcon },
    ],
  },
  {
    title: "More",
    items: [
      { to: "/leads", label: "Lead radar", icon: ClipboardList },
      { to: "/lookup", label: "User lookup", icon: Search },
      { to: "/one-qr", label: "One QR", icon: QrCode },
      { to: "/subscription", label: "Subscriptions", icon: Crown },
      { to: "/scan-insights", label: "Scan insights", icon: Activity },
      { to: "/kyc", label: "KYC providers", icon: ShieldCheck },
      { to: "/kyc-review", label: "KYC submissions", icon: ClipboardList },
      { to: "/cashfree", label: "Cashfree", icon: Zap },
      { to: "/logistics", label: "Delivery", icon: Truck },
      { to: "/sms", label: "SMS", icon: MessageSquare },
      { to: "/whatsapp", label: "WhatsApp", icon: MessageCircle },
      { to: "/communication", label: "Voice", icon: MessageCircle },
      { to: "/firebase", label: "Firebase", icon: Flame },
      { to: "/maps", label: "Maps", icon: MapIcon },
      { to: "/api-keys", label: "Media keys", icon: KeyRound },
      { to: "/devices", label: "Device unlock", icon: Smartphone },
      { to: "/test-accounts", label: "Test accounts", icon: ShieldCheck },
      { to: "/forms", label: "Forms", icon: FileText },
      { to: "/branding", label: "Branding", icon: Palette },
      { to: "/legal", label: "Legal", icon: FileText },
      { to: "/web", label: "Website CMS", icon: Globe },
      { to: "/home-content", label: "Home content", icon: LayoutDashboard },
      { to: "/onboarding", label: "App onboarding", icon: LayoutDashboard },
      { to: "/video", label: "Onboarding video", icon: Video },
      { to: "/staff-ops", label: "Staff tasks table", icon: UserCog },
      { to: "/notifications", label: "Notification log", icon: Bell },
      { to: "/system-status", label: "System table", icon: Activity },
    ],
  },
];

const ORANGE_GRAD = "linear-gradient(135deg, #F7A531, #EE6A0D)";

function publicSiteUrl() {
  const env = (import.meta.env.VITE_PUBLIC_SITE_URL as string | undefined)?.replace(/\/$/, "");
  if (env) return env;
  if (typeof window !== "undefined" && window.location.port === "5173") return "http://localhost:4000";
  return typeof window !== "undefined" ? window.location.origin : "";
}

export function AdminLayout({ children }: { children?: ReactNode }) {
  const navigate = useNavigate();
  const location = useLocation();
  const [loading, setLoading] = useState(true);
  const [email, setEmail] = useState<string | null>(null);
  const [roles, setRoles] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [switchOpen, setSwitchOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(() => location.pathname.startsWith("/web") || NAV_GROUPS.find((g) => g.title === "More")?.items.some((item) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)) === true);
  const badges = useQuery({
    queryKey: ["admin-nav-badges"],
    queryFn: async () => {
      const [vendors, wallet, feedback, desk, qr, offers] = await Promise.all([
        apiFetch("/v1/admin/vendors").then(asList).catch(() => []),
        apiFetch("/v1/admin/wallet-requests?status=pending").then((d) => {
          const rec = asRecord(d);
          return Array.isArray(rec.requests) ? (rec.requests as Record<string, unknown>[]) : asList(d);
        }).catch(() => []),
        apiFetch("/v1/admin/table/feedback_reports").then(asList).catch(() => []),
        apiFetch("/v1/admin/staff/desk").then(asList).catch(() => []),
        apiFetch("/v1/admin/staff/qr-requests").then(asList).catch(() => []),
        apiFetch("/v1/admin/table/web_offers").then(asList).catch(() => []),
      ]);
      const pendingVendors = vendors.filter((v) => !bool(v.verified) && !bool(v.is_blocked) && str(v.status) !== "rejected").length;
      const openFeedback = feedback.filter((r) => !["resolved", "closed", "fixed"].includes(str(r.status))).length;
      return {
        vendors: pendingVendors,
        pay: wallet.filter((r) => str(r.status, "pending") === "pending").length,
        ads: offers.filter((r) => str(r.status) === "pending" || bool(r.needs_review)).length,
        qr: qr.length,
        support: openFeedback,
        health: openFeedback,
        onb: desk.length,
      } satisfies BadgeMap;
    },
    refetchInterval: 60_000,
  });
  const [bootError, setBootError] = useState<string | null>(null);
  const isEmbed =
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("embed") === "1";

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const local = getLocalSession();
      const user = local ? { id: "local", email: local.email ?? null } : null;
      if (!user) {
        navigate("/login", { replace: true });
        return;
      }
      try {
        const me = await apiFetch<AdminMe>("/v1/admin/me");
        const r = extractRoles(me);
        const ok = r.length === 0 || isAdminRoles(r);
        if (!ok) {
          clearLocalSession();
          navigate("/login", { replace: true });
          return;
        }
        if (cancelled) return;
        setEmail(me.email ?? me.user?.email ?? user.email ?? null);
        setRoles(r.length ? r : ["admin"]);
        setBootError(null);
        setLoading(false);
      } catch (err: unknown) {
        const status = err && typeof err === "object" && "status" in err ? Number((err as { status: number }).status) : 0;
        if (status === 401 || status === 403) {
          clearLocalSession();
          navigate("/login", { replace: true });
          return;
        }
        if (cancelled) return;
        setEmail(user.email ?? null);
        setRoles(["admin"]);
        setBootError(err instanceof Error ? err.message : "Admin session verify fail.");
        setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  const logout = async () => {
    clearLocalSession();
    navigate("/login");
  };

  if (loading) {
    return (
      <div className="min-h-screen grid place-items-center" style={{ background: "var(--admin-page-bg)" }}>
        <Loader2 className="h-8 w-8 animate-spin text-[#d4af37]" />
      </div>
    );
  }

  const topRole = roles.includes("super_admin")
    ? "Owner"
    : roles.includes("admin")
      ? "Admin"
      : roles.includes("moderator")
        ? "Moderator"
        : "Support";

  const section =
    NAV_GROUPS.flatMap((g) => g.items)
      .filter((item) =>
        item.to === "/"
          ? location.pathname === "/"
          : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`),
      )
      .sort((a, b) => b.to.length - a.to.length)[0]?.label ??
    (location.pathname.startsWith("/users/") ? "User" : location.pathname === "/profile" ? "Profile" : "Admin");

  const submitSearch = (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    navigate(q ? `/data?q=${encodeURIComponent(q)}` : "/data");
    setOpen(false);
  };

  const Sidebar = (
    <aside
      className="h-full w-[236px] flex flex-col"
      style={{ background: "#14131a", color: "#c9c7d4" }}
    >
      <div className="px-3 pt-4 pb-3 flex items-center gap-2.5">
        <div className="h-9 w-9 rounded-[10px] grid place-items-center shrink-0 text-white font-extrabold" style={{ background: ORANGE_GRAD }}>
          K
        </div>
        <div className="min-w-0">
          <h1 className="text-[15px] font-extrabold leading-tight text-white truncate">Karo Online</h1>
          <p className="text-[10.5px] font-bold tracking-wide text-[#8d8b9a]">ADMIN CONSOLE</p>
        </div>
        <button
          onClick={() => setOpen(false)}
          className="lg:hidden ml-auto p-2 rounded-lg hover:bg-[#d4af37]/10"
          style={{ color: "var(--admin-nav)" }}
          aria-label="Close menu"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-1.5 pb-3 space-y-1">
        {NAV_GROUPS.map((group) => (
          <div key={group.title}>
            {group.title === "More" ? (
              <button
                type="button"
                onClick={() => setMoreOpen((v) => !v)}
                className="w-full text-left px-2.5 mt-3.5 mb-1.5 text-[10px] font-bold tracking-[1.4px] text-[#6f6d7c]"
              >
                {moreOpen ? "MORE ▾" : "MORE ▸"}
              </button>
            ) : (
              <p className="px-2.5 mt-3.5 mb-1.5 text-[10px] font-bold tracking-[1.4px] text-[#6f6d7c]">
                {group.title.toUpperCase()}
              </p>
            )}
            <div className={`space-y-1 ${group.title === "More" && !moreOpen ? "hidden" : ""}`}>
              {group.items.map((item) => {
                const isActive =
                  item.to === "/"
                    ? location.pathname === "/"
                    : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`);
                const Icon = item.icon;
                return (
                  <Link
                    key={item.to}
                    to={item.to}
                    className={`flex items-center gap-2.5 px-2.5 py-2 rounded-[11px] text-[13.5px] font-semibold transition ${
                      isActive ? "text-white" : "text-[#c9c7d4] hover:bg-[#1f1e27]"
                    }`}
                    style={isActive ? { background: ORANGE_GRAD } : undefined}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="truncate flex-1">{item.label}</span>
                    {item.badge && (badges.data?.[item.badge] ?? 0) > 0 && (
                      <span className={`ml-auto text-[10.5px] font-extrabold rounded-full px-1.5 ${isActive ? "bg-white text-[#C2540A]" : "bg-[#EE6A0D] text-white"}`}>
                        {badges.data?.[item.badge]}
                      </span>
                    )}
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="px-2 pt-3 pb-2 space-y-1.5">
        <button
          onClick={() => setSwitchOpen(true)}
          className="w-full flex items-center justify-center rounded-xl border border-[#2a2935] bg-[#1b1a23] text-white text-[12.5px] font-extrabold py-2.5"
        >
          ⇄ Panel badlein
        </button>
        <a
          href={publicSiteUrl() || "/"}
          className="w-full flex items-center justify-center rounded-xl border border-[#2a2935] bg-[#1b1a23] text-white text-[12.5px] font-extrabold py-2.5"
        >
          ← App par wapas
        </a>
        <button
          onClick={logout}
          className="w-full flex items-center justify-center gap-2 rounded-xl border border-[#2a2935] bg-[#1b1a23] text-white text-[12.5px] font-extrabold py-2.5"
        >
          <LogOut className="h-3.5 w-3.5" /> Log out
        </button>
      </div>
    </aside>
  );

  return (
    <div className="min-h-screen flex" style={{ background: "#F4F5F8", color: "#16151d" }}>
      <div className="hidden lg:block sticky top-0 h-screen">{Sidebar}</div>

      {open && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div className="absolute inset-0 bg-[rgba(10,10,15,.45)]" onClick={() => setOpen(false)} />
          <div className="relative h-full shadow-[20px_0_50px_rgba(0,0,0,.3)]">{Sidebar}</div>
        </div>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-16 flex items-center gap-3 px-3 sm:px-5 bg-white border-b border-[#E8E9EF]">
          <button
            onClick={() => setOpen(true)}
            className="lg:hidden h-10 w-10 rounded-xl border border-[#E8E9EF] bg-white grid place-items-center"
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>
          <h2 className="text-base sm:text-lg font-extrabold truncate flex-1">{section}</h2>
          <form onSubmit={submitSearch} className="hidden md:flex items-center gap-2 h-10 w-[300px] bg-[#F4F5F8] rounded-xl px-3 text-[#8a8a99]">
            <Search className="h-4 w-4 shrink-0" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Vendor, order, customer dhoondhein…"
              className="bg-transparent border-0 outline-none text-[13px] text-[#16151d] w-full placeholder:text-[#8a8a99]"
            />
          </form>
          <button type="button" onClick={() => setSwitchOpen(true)} className="h-10 w-10 rounded-xl border border-[#E8E9EF] bg-white grid place-items-center" aria-label="Panel badlein">⇄</button>
          <Link to="/feedback" className="relative h-10 w-10 rounded-xl border border-[#E8E9EF] bg-white grid place-items-center" aria-label="Support">
            <Bell className="h-4 w-4" />
            <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[#E5484D]" />
          </Link>
          <Link to="/profile" className="flex items-center gap-2 text-[12.5px] font-bold shrink-0">
            <span className="h-9 w-9 rounded-full grid place-items-center text-white text-xs font-extrabold" style={{ background: "#EE6A0D" }}>
              {(email ?? "A").slice(0, 1).toUpperCase()}
            </span>
            <span className="hidden sm:block max-w-[140px] truncate">{email?.split("@")[0] ?? "Admin"} · {topRole}</span>
          </Link>
        </header>

        <main className="flex-1 px-3 sm:px-5 py-5 max-w-[1400px] w-full mx-auto">
          {bootError && (
            <div className="mb-4">
              <ErrorBanner message={bootError} />
            </div>
          )}
          {children ?? <Outlet />}
        </main>
      </div>
      {!open && (
        <button
          type="button"
          className="lg:hidden fixed left-0 top-1/2 -translate-y-1/2 z-40 h-[74px] w-4 rounded-r-xl bg-[#16151d] text-[#F7A531]"
          onClick={() => setOpen(true)}
          aria-label="Menu kholein"
        >
          »
        </button>
      )}
      {switchOpen && (
        <div className="fixed inset-0 z-[60] bg-[rgba(10,10,15,.5)] grid place-items-end sm:place-items-center p-3" onClick={() => setSwitchOpen(false)}>
          <div className="w-full max-w-md bg-white rounded-3xl p-4" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-extrabold text-lg">Panel badlein</h3>
            <p className="text-sm text-[#7b7a88] font-semibold mb-3">Customer app, vendor page, ya admin.</p>
            <a href={publicSiteUrl() || "/"} className="flex items-center gap-3 rounded-2xl border border-[#E8E9EF] p-3 mb-2 font-extrabold">🛍️ Customer app</a>
            <a href={publicSiteUrl() || "/"} className="flex items-center gap-3 rounded-2xl border border-[#E8E9EF] p-3 mb-2 font-extrabold">🏪 Public site</a>
            <button type="button" className="w-full text-left flex items-center gap-3 rounded-2xl border border-[#16A34A] bg-[#F3FBF6] p-3 font-extrabold" onClick={() => setSwitchOpen(false)}>🛡️ Admin · abhi yahan</button>
          </div>
        </div>
      )}
      {!isEmbed && <FloatingPhoneMockup />}
    </div>
  );
}

export function PageHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 mb-4">
      <div>
        <h2 className="sr-only">{title}</h2>
        {subtitle && <p className="text-[13px] font-semibold text-[#7b7a88]">{subtitle}</p>}
      </div>
      {action}
    </div>
  );
}

export function GoldCard({
  children,
  className = "",
}: {
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`rounded-[18px] border bg-white ${className}`}
      style={{ borderColor: "#E8E9EF", color: "#16151d" }}
    >
      {children}
    </div>
  );
}

export function GoldButton({
  children,
  onClick,
  type = "button",
  disabled,
  variant = "primary",
  size = "md",
  className = "",
}: {
  children: ReactNode;
  onClick?: () => void;
  type?: "button" | "submit";
  disabled?: boolean;
  variant?: "primary" | "outline" | "danger";
  size?: "sm" | "md";
  className?: string;
}) {
  const sz = size === "sm" ? "px-3 py-1.5 text-xs" : "px-4 py-2.5 text-[13px]";
  if (variant === "primary") {
    return (
      <button
        type={type}
        onClick={onClick}
        disabled={disabled}
        className={`${sz} rounded-xl font-extrabold text-white disabled:opacity-50 active:scale-[0.98] transition ${className}`}
        style={{ background: ORANGE_GRAD }}
      >
        {children}
      </button>
    );
  }
  if (variant === "danger") {
    return (
      <button
        type={type}
        onClick={onClick}
        disabled={disabled}
        className={`${sz} rounded-xl font-extrabold border border-[#f3c0c2] text-[#C02A2F] bg-[#FDECEC] disabled:opacity-50 transition ${className}`}
      >
        {children}
      </button>
    );
  }
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`${sz} rounded-xl font-extrabold border border-[#E1E2EA] bg-white text-[#16151d] disabled:opacity-50 transition ${className}`}
    >
      {children}
    </button>
  );
}

export function GoldToggle({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onChange(!value)}
      className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl border border-[#E8E9EF] bg-white text-left"
    >
      <span className="text-[13px] font-bold text-[#16151d]">{label}</span>
      <div
        className={`relative h-[23px] w-10 rounded-full transition ${value ? "" : "bg-[#D9DAE3]"}`}
        style={value ? { background: "#16A34A" } : undefined}
      >
        <div
          className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ${
            value ? "left-[18px]" : "left-0.5"
          }`}
        />
      </div>
    </button>
  );
}

export const inputCls = "admin-input";
