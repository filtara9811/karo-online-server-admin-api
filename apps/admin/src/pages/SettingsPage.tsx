import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Save,
  Loader2,
  Facebook,
  Instagram,
  Twitter,
  Send,
  Youtube,
  Linkedin,
  MessageCircle,
} from "lucide-react";
import { apiFetch, asList, asRecord, bool, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { GoldButton, GoldCard, GoldToggle, PageHeader } from "@/components/admin/AdminLayout";

type Links = {
  facebook: string;
  instagram: string;
  twitter: string;
  telegram: string;
  youtube: string;
  linkedin: string;
  whatsapp: string;
};

const EMPTY: Links = {
  facebook: "",
  instagram: "",
  twitter: "",
  telegram: "",
  youtube: "",
  linkedin: "",
  whatsapp: "",
};

const FIELDS: Array<{
  key: keyof Links;
  label: string;
  Icon: typeof Facebook;
  color: string;
  placeholder: string;
}> = [
  { key: "facebook", label: "Facebook", Icon: Facebook, color: "#1877F2", placeholder: "https://facebook.com/yourpage" },
  { key: "instagram", label: "Instagram", Icon: Instagram, color: "#E4405F", placeholder: "https://instagram.com/yourhandle" },
  { key: "twitter", label: "X (Twitter)", Icon: Twitter, color: "#000", placeholder: "https://x.com/yourhandle" },
  { key: "telegram", label: "Telegram", Icon: Send, color: "#0088cc", placeholder: "https://t.me/yourchannel" },
  { key: "youtube", label: "YouTube", Icon: Youtube, color: "#FF0000", placeholder: "https://youtube.com/@yourchannel" },
  { key: "linkedin", label: "LinkedIn", Icon: Linkedin, color: "#0A66C2", placeholder: "https://linkedin.com/company/..." },
  { key: "whatsapp", label: "WhatsApp", Icon: MessageCircle, color: "#25D366", placeholder: "https://wa.me/91XXXXXXXXXX" },
];

type Rules = {
  maintenance: boolean;
  force_update: boolean;
  vendor_auto_approve: boolean;
  cash_on_delivery: boolean;
  floating_bubble: boolean;
  commission_percent: string;
  qr_scan_offer: string;
  own_qr_commission: string;
  referral_reward: string;
  lead_coins: string;
};

const RULES: Rules = {
  maintenance: false,
  force_update: false,
  vendor_auto_approve: false,
  cash_on_delivery: true,
  floating_bubble: false,
  commission_percent: "5",
  qr_scan_offer: "",
  own_qr_commission: "0",
  referral_reward: "100",
  lead_coins: "2",
};

export default function SettingsPage() {
  const [links, setLinks] = useState<Links>(EMPTY);
  const [rules, setRules] = useState<Rules>(RULES);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [saveOk, setSaveOk] = useState<string | null>(null);

  const q = useQuery({
    queryKey: ["admin-table", "app_settings"],
    queryFn: async () => asList(await apiFetch("/v1/admin/table/app_settings")),
  });

  useEffect(() => {
    if (!q.data) return;
    const row = q.data.find((r) => str(r.key) === "social_links");
    const val = row ? asRecord(row.value) : {};
    setLinks({ ...EMPTY, ...(val as Partial<Links>) });
    const rulesRow = q.data.find((r) => str(r.key) === "platform_rules");
    const savedRules = rulesRow ? asRecord(rulesRow.value) : {};
    setRules({
      ...RULES,
      ...(savedRules as Partial<Rules>),
      floating_bubble: bool(savedRules.floating_bubble),
      qr_scan_offer: str(savedRules.qr_scan_offer),
    });
  }, [q.data]);

  const save = async () => {
    setSaving(true);
    setSaveErr(null);
    setSaveOk(null);
    try {
      await apiFetch("/v1/admin/table/app_settings", {
        method: "POST",
        body: JSON.stringify({ key: "social_links", value: links }),
      });
      await apiFetch("/v1/admin/table/app_settings", {
        method: "POST",
        body: JSON.stringify({ key: "platform_rules", value: rules }),
      });
      setSaveOk("Settings saved");
    } catch (err: unknown) {
      setSaveErr(err instanceof Error ? err.message : "Save fail");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="App Settings"
        subtitle="App controls, money rules, and the links shown in the customer app footer"
      />

      {q.isError && (
        <div className="mb-4">
          <ErrorBanner
            message={q.error instanceof Error ? q.error.message : "Settings load fail"}
            onRetry={() => q.refetch()}
          />
        </div>
      )}
      {saveErr && (
        <div className="mb-4">
          <ErrorBanner message={saveErr} />
        </div>
      )}
      {saveOk && (
        <div className="mb-4 rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-200">
          {saveOk}
        </div>
      )}

      {q.isLoading ? (
        <div className="grid place-items-center py-20">
          <Loader2 className="h-6 w-6 animate-spin text-[#d4af37]" />
        </div>
      ) : (
        <div className="grid lg:grid-cols-2 gap-4 max-w-5xl">
        <GoldCard className="p-5 space-y-3">
          <h3 className="font-extrabold">App control</h3>
          <GoldToggle label="Maintenance mode" value={rules.maintenance} onChange={(v) => setRules({ ...rules, maintenance: v })} />
          <GoldToggle label="Force update" value={rules.force_update} onChange={(v) => setRules({ ...rules, force_update: v })} />
          <GoldToggle label="Vendor auto-approve" value={rules.vendor_auto_approve} onChange={(v) => setRules({ ...rules, vendor_auto_approve: v })} />
          <GoldToggle label="Cash on delivery" value={rules.cash_on_delivery} onChange={(v) => setRules({ ...rules, cash_on_delivery: v })} />
          <GoldToggle label="Floating bubble (Android) — chhota bubble" value={rules.floating_bubble} onChange={(v) => setRules({ ...rules, floating_bubble: v })} />
          <p className="text-xs text-[#7b7a88] font-semibold">Vendors ke liye, sirf Android. Doosri app ke upar chhota floating bubble.</p>
          <h3 className="font-extrabold pt-2">Money rules</h3>
          {(
            [
              ["commission_percent", "Commission %"],
              ["own_qr_commission", "Own QR commission %"],
              ["referral_reward", "Referral reward ₹"],
              ["qr_scan_offer", "QR scan offer (₹) — pehle order par chhoot"],
              ["lead_coins", "Coins per lead"],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="block text-sm font-bold text-[#5b5a68]">
              {label}
              <input className="admin-input mt-1" value={rules[key]} onChange={(e) => setRules({ ...rules, [key]: e.target.value })} />
            </label>
          ))}
        </GoldCard>
        <GoldCard className="p-5 space-y-4">
          <h3 className="text-sm uppercase tracking-widest text-[#d4af37] font-bold">
            Social Media Links
          </h3>
          {FIELDS.map(({ key, label, Icon, color, placeholder }) => (
            <div key={key} className="flex items-center gap-3">
              <div className="h-10 w-10 rounded-lg grid place-items-center bg-black/40 border border-[#d4af37]/30 flex-shrink-0">
                <Icon className="h-5 w-5" style={{ color }} />
              </div>
              <div className="flex-1">
                <label className="text-[10px] uppercase tracking-wider text-[#d4af37]/70 font-bold">
                  {label}
                </label>
                <input
                  value={links[key]}
                  onChange={(e) => setLinks({ ...links, [key]: e.target.value })}
                  placeholder={placeholder}
                  className="w-full mt-0.5 px-3 py-2 rounded-lg bg-black/40 border border-[#d4af37]/30 text-[#fff8dc] outline-none focus:border-[#d4af37] text-xs"
                />
              </div>
            </div>
          ))}
          <div className="flex justify-end pt-3 border-t border-[#d4af37]/20">
            <GoldButton onClick={save} disabled={saving}>
              {saving ? (
                <Loader2 className="h-3 w-3 inline animate-spin mr-1" />
              ) : (
                <Save className="h-3 w-3 inline -mt-0.5 mr-1" />
              )}
              Save Settings
            </GoldButton>
          </div>
          <p className="text-xs text-[#7b7a88] font-semibold">
            Empty social fields stay hidden on the customer footer. Use full https URLs.
          </p>
        </GoldCard>
        </div>
      )}
    </div>
  );
}
