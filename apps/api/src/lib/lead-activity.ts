import { ensureVendorSchema } from "./apply-vendor-schema.js";
import { getPool } from "./pg-client.js";

/** One step in a customer request. Never throws and never stores a phone number. */
export async function logLeadActivity(
  leadId: string,
  event: string,
  message: string,
  meta: Record<string, unknown> = {},
  actor?: { id?: string | null; role?: string | null },
) {
  try {
    await ensureVendorSchema();
    await getPool().query(
      `insert into public.lead_activity (lead_id, event, actor_id, actor_role, message, meta)
       values ($1, $2, $3, $4, $5, $6::jsonb)`,
      [leadId, event.slice(0, 40), actor?.id ?? null, actor?.role ?? null, message.slice(0, 300), JSON.stringify(meta)],
    );
  } catch (err) {
    console.warn("[lead-activity]", err instanceof Error ? err.message : err);
  }
}

export async function leadActivity(leadId: string) {
  await ensureVendorSchema();
  const { rows } = await getPool().query(
    `select id, event, actor_id, actor_role, message, meta, created_at
       from public.lead_activity where lead_id = $1 order by created_at`,
    [leadId],
  );
  return rows;
}
