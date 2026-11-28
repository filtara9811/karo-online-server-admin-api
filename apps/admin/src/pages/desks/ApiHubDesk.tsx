import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { apiFetch, asList, bool, str } from "@/lib/api";
import { ErrorBanner } from "@/components/admin/ErrorBanner";
import { Banner, Field, Kpi, KpiGrid, Panel, Pill, TextInput, Toggle } from "@/components/admin/console-ui";

const SECRET_KEY = /key|secret|token|password|json/i;

const SERVICES = [
  { table: "sms_gateways", title: "SMS", to: "/sms" },
  { table: "whatsapp_providers", title: "WhatsApp", to: "/whatsapp" },
  { table: "payment_gateways", title: "Payments", to: "/payments" },
  { table: "cashfree_services", title: "Cashfree", to: "/cashfree" },
  { table: "maps_services", title: "Maps", to: "/maps" },
  { table: "firebase_services", title: "Firebase", to: "/firebase" },
  { table: "kyc_providers", title: "KYC", to: "/kyc" },
  { table: "logistics_gateways", title: "Delivery", to: "/logistics" },
  { table: "voice_providers", title: "Voice", to: "/communication" },
] as const;

function errText(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}

function gatewayName(row: Record<string, unknown>) {
  return str(row.display_name || row.name || row.provider || row.service_key || row.title, "—");
}

function isOn(row: Record<string, unknown>) {
  if ("is_active" in row) return bool(row.is_active);
  const status = str(row.status).toLowerCase();
  return status === "active" || status === "live" || status === "enabled";
}

function hasSavedKey(value: unknown, depth = 0): boolean {
  if (depth > 4 || value == null) return false;
  if (Array.isArray(value)) return value.some((entry) => hasSavedKey(entry, depth + 1));
  if (typeof value !== "object") return false;
  return Object.entries(value as Record<string, unknown>).some(([key, entry]) => {
    if (key === "id" || key === "is_active" || key === "status") return false;
    if (SECRET_KEY.test(key)) {
      if (entry == null || entry === "" || entry === false) return false;
      if (Array.isArray(entry)) return entry.length > 0;
      if (typeof entry === "object") return Object.keys(entry).length > 0;
      return true;
    }
    if (entry && typeof entry === "object") return hasSavedKey(entry, depth + 1);
    return false;
  });
}

function activeBody(id: string, isActive: boolean) {
  const body: Record<string, unknown> = { id, is_active: isActive };
  for (const key of Object.keys(body)) {
    if (SECRET_KEY.test(key)) delete body[key];
  }
  return body;
}

export default function ApiHubDesk() {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const results = useQueries({
    queries: SERVICES.map((service) => ({
      queryKey: ["admin-api-hub", service.table],
      queryFn: async () => asList(await apiFetch(`/v1/admin/table/${service.table}?limit=500`)),
    })),
  });

  const pending = results.some((result) => result.isLoading);
  const loaded = results.flatMap((result, index) =>
    (result.data ?? []).map((row) => ({ row, service: SERVICES[index] })),
  );
  const active = loaded.filter(({ row }) => isOn(row)).length;
  const query = search.trim().toLowerCase();
  const visible = loaded.filter(({ row, service }) => {
    if (!query) return true;
    return (
      gatewayName(row).toLowerCase().includes(query) ||
      service.title.toLowerCase().includes(query) ||
      str(row.provider).toLowerCase().includes(query)
    );
  });
  const failures = results
    .map((result, index) => (result.isError ? `${SERVICES[index].title}: ${errText(result.error, "Load fail")}` : ""))
    .filter(Boolean);

  async function toggle(table: string, row: Record<string, unknown>) {
    const id = str(row.id);
    if (!id || busyId) return;
    setBusyId(id);
    setErr(null);
    try {
      await apiFetch(`/v1/admin/table/${table}`, {
        method: "PATCH",
        body: JSON.stringify(activeBody(id, !isOn(row))),
      });
      await qc.invalidateQueries({ queryKey: ["admin-api-hub", table] });
    } catch (error) {
      setErr(errText(error, "Status save fail"));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <>
      <KpiGrid>
        <Kpi label="Gateways" value={pending ? "—" : loaded.length} />
        <Kpi label="Active" value={pending ? "—" : active} />
      </KpiGrid>
      <Banner>Backup routing har setup page par configure hoti hai.</Banner>
      <Panel title="Services" aside={<Link to="/api-keys">Media keys — Open setup</Link>}>
        <Field label="Dhoondhein">
          <TextInput value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Service ya provider" />
        </Field>
        {failures.length > 0 && (
          <div className="mb-3">
            <ErrorBanner
              message={failures.join(" · ")}
              onRetry={() => {
                results.forEach((result) => result.refetch());
              }}
            />
          </div>
        )}
        {err && (
          <div className="mb-3">
            <ErrorBanner message={err} />
          </div>
        )}
        {pending && loaded.length === 0 ? (
          <div className="ko-empty">Gateways load ho rahe hain</div>
        ) : visible.length === 0 ? (
          <div className="ko-empty">{loaded.length === 0 ? "Koi gateway row nahi mili." : "Is search me koi service nahi."}</div>
        ) : (
          <div className="grid sm:grid-cols-2 gap-3">
            {visible.map(({ row, service }) => {
              const id = str(row.id);
              const saved = hasSavedKey(row);
              return (
                <Panel
                  key={`${service.table}-${id}`}
                  title={gatewayName(row)}
                  aside={
                    <Toggle
                      on={isOn(row)}
                      label={isOn(row) ? "Band karein" : "Chalu karein"}
                      onClick={() => toggle(service.table, row)}
                    />
                  }
                >
                  <p style={{ marginTop: 0 }}>
                    {service.title}
                    {busyId === id ? " · save ho raha hai" : ""}
                  </p>
                  <Pill tone={saved ? "ok" : "pd"}>{saved ? "key saved" : "key missing"}</Pill>
                  <div style={{ marginTop: 10 }}>
                    <Link to={service.to} style={{ fontWeight: 800, color: "#C2540A" }}>
                      Open setup
                    </Link>
                  </div>
                </Panel>
              );
            })}
          </div>
        )}
      </Panel>
    </>
  );
}
