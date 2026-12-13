import { createHash, randomBytes, randomInt } from "crypto";
import { z } from "zod";
import { createAnonClient, getServiceRoleClient, tryServiceRole } from "./supabase.js";
import { asJson } from "./geo.js";
import { hasDatabase } from "./pg-client.js";

function dbClient() {
  return tryServiceRole() ?? createAnonClient();
}

export const PhoneSchema = z.object({
  phone: z
    .string()
    .min(8)
    .max(20)
    .transform((s) => s.replace(/\D/g, "").slice(-10)),
});

export const SendOtpSchema = z.object({
  phone: z
    .string()
    .min(8)
    .max(20)
    .transform((s) => s.replace(/\D/g, "").slice(-10)),
  channel: z.enum(["sms", "whatsapp"]).optional().default("sms"),
});

export const VerifySchema = z.object({
  phone: z
    .string()
    .min(8)
    .max(20)
    .transform((s) => s.replace(/\D/g, "").slice(-10)),
  code: z.string().min(4).max(6).regex(/^\d+$/),
});

export const FinalizeCustomerSchema = z.object({
  name: z.string().min(2).max(120),
  gender: z.string().max(40).nullish().transform((v) => v ?? ""),
  phone: z
    .string()
    .min(8)
    .max(20)
    .transform((s) => s.replace(/\D/g, "").slice(-10)),
  email: z.string().max(160).nullish().transform((v) => v ?? ""),
  address: z.string().max(500).nullish().transform((v) => v ?? ""),
  referral: z.string().max(40).nullish().transform((v) => v ?? ""),
});

function hash(code: string, phone: string) {
  return createHash("sha256").update(`${phone}:${code}:karoonline`).digest("hex");
}

/**
 * Temporary testing code for every phone, including production.
 * Remove this once app testing is finished — anyone can sign in with it.
 */
function fixedTestOtp(): string | null {
  return "1234";
}

async function lookupTestAccount(phone: string) {
  const admin = dbClient();
  const { data, error } = await admin
    .from("test_accounts")
    .select("phone, otp_code, enabled")
    .eq("phone", phone)
    .eq("enabled", true)
    .maybeSingle();
  if (error || !data) return null;
  return data as { phone: string; otp_code: string; enabled: boolean };
}

async function markLatestOtpVerified(phone: string) {
  const admin = getServiceRoleClient();
  const verifiedAt = new Date().toISOString();
  const { data: rows } = await admin
    .from("otp_codes")
    .select("id")
    .eq("phone", phone)
    .is("verified_at", null)
    .order("created_at", { ascending: false })
    .limit(1);
  const latest = rows?.[0];
  if (latest) {
    await admin.from("otp_codes").update({ verified_at: verifiedAt }).eq("id", latest.id);
    return;
  }
  await admin.from("otp_codes").insert({
    phone,
    code_hash: hash("test-auto-verified", phone),
    provider: "test_bypass",
    verified_at: verifiedAt,
  });
}

function customerUuidFromPhone(phone: string) {
  const hex = createHash("sha256").update(`ko-customer:${phone}`).digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function phoneAuthEmail(phone: string) {
  return `phone-${phone}@auth.karoonline.local`;
}

export async function ensurePhoneAuthUser(phone: string) {
  const admin = getServiceRoleClient();
  const { data: existingCustomer } = await admin
    .from("customers")
    .select("user_id")
    .eq("phone", phone)
    .maybeSingle();
  const userId = existingCustomer?.user_id ?? customerUuidFromPhone(phone);
  const email = phoneAuthEmail(phone);
  const password = `${randomBytes(24).toString("base64url")}Aa1!`;
  const userData = {
    email,
    password,
    email_confirm: true,
    user_metadata: { phone, signup_method: "phone_otp" },
  };

  const { error: updateErr } = await admin.auth.admin.updateUserById(userId, userData);
  if (updateErr) {
    const { error: createErr } = await admin.auth.admin.createUser({ id: userId, ...userData });
    if (createErr) {
      const { error: retryErr } = await admin.auth.admin.updateUserById(userId, userData);
      if (retryErr) throw new Error(createErr.message || retryErr.message || "Could not create login session");
    }
  }

  return { userId, email, password };
}

export async function issuePhoneSession(phone: string) {
  const admin = getServiceRoleClient();
  const authUser = await ensurePhoneAuthUser(phone);
  const { data: signedIn, error: signErr } = await admin.auth.signInWithPassword({
    email: authUser.email,
    password: authUser.password,
  });
  if (signErr || !signedIn.session) {
    throw new Error(signErr?.message || "Could not start the login session");
  }
  const s = signedIn.session;
  return {
    userId: authUser.userId,
    email: authUser.email,
    access_token: s.access_token,
    refresh_token: s.refresh_token,
    session: {
      access_token: s.access_token,
      refresh_token: s.refresh_token,
      expires_in: s.expires_in,
      expires_at: s.expires_at,
      token_type: s.token_type,
      user: s.user,
    },
  };
}

type SmsTemplate = {
  event?: string;
  label?: string;
  template_id?: string;
  variables?: string;
};

type SmsConfig = Record<string, unknown> & {
  api_key?: string;
  auth_key?: string;
  country?: string;
  message_id?: string;
  route?: string;
  sender_id?: string;
  template_id?: string;
  templates?: SmsTemplate[];
  variables?: string;
  variables_values?: string;
};

function getTemplate(cfg: SmsConfig, event = "otp") {
  const templates = Array.isArray(cfg.templates) ? cfg.templates : [];
  return templates.find((t) => (t.event || "").toLowerCase() === event) ?? templates[0] ?? null;
}

function asSmsConfig(value: unknown): SmsConfig {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as SmsConfig) : {};
}

function renderVariables(pattern: string | undefined, code: string) {
  const rendered = (pattern || "{otp}")
    .replace(/\{#var#\}/gi, code)
    .replace(/\{otp\}/gi, code)
    .replace(/\{code\}/gi, code)
    .replace(/#VAR#/gi, code);
  return rendered
    .split(/[|,]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .join("|");
}

export async function logSystem(
  kind: "sms" | "otp" | "payment",
  provider: string | null,
  status: "success" | "error",
  message: string,
  meta: unknown = {},
): Promise<boolean> {
  const text = message.slice(0, 500);
  console[status === "error" ? "error" : "log"](`[otp] ${provider ?? kind} ${status}: ${text}`);
  try {
    const admin = tryServiceRole();
    if (!admin) return false;
    const { error } = await admin.from("system_logs").insert({
      kind,
      provider,
      status,
      message: text,
      meta: meta ?? {},
    });
    if (error) {
      console.error("[system_logs.insert] rejected", error.message);
      return false;
    }
    return true;
  } catch (e) {
    console.error("[system_logs.insert] failed", e);
    return false;
  }
}

type GatewayRow = {
  provider: string;
  is_active: boolean | null;
  is_test_mode: boolean | null;
  config: unknown;
  updated_at: string | null;
};

async function readSmsGateways(): Promise<{ rows: GatewayRow[]; error: string | null }> {
  const admin = dbClient();
  let lastError: string | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { data, error } = await admin
        .from("sms_gateways")
        .select("provider, is_active, is_test_mode, config, updated_at")
        .order("updated_at", { ascending: false })
        .limit(20);
      if (!error) return { rows: (data ?? []) as GatewayRow[], error: null };
      lastError = error.message;
    } catch (e) {
      lastError = (e as Error)?.message || "unknown error";
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, 350));
  }
  return { rows: [], error: lastError };
}

async function getActiveSmsGateway(): Promise<{ gateway: GatewayRow | null; error: string | null }> {
  const { rows, error } = await readSmsGateways();
  if (error) {
    const message = `SMS gateway lookup failed: ${error}`;
    const logged = await logSystem("otp", null, "error", message);
    return { gateway: null, error: logged ? message : `${message} (the log could not be written either)` };
  }

  const active = rows.find((r) => r.is_active) ?? null;
  if (active) return { gateway: active, error: null };

  const liveFast2sms = rows.find((r) => {
    const cfg = asSmsConfig(r.config);
    return r.provider === "fast2sms" && !r.is_test_mode && !!cfg.api_key?.trim();
  });
  if (liveFast2sms) {
    await logSystem("otp", liveFast2sms.provider, "error", "No active gateway flag found; using Fast2SMS live fallback", {
      table_snapshot: asJson(rows.map((r) => ({ provider: r.provider, is_active: r.is_active, is_test_mode: r.is_test_mode }))),
    });
    return { gateway: liveFast2sms, error: null };
  }

  const logged = await logSystem("otp", null, "error", "getActiveSmsGateway returned null", {
    table_snapshot: asJson(rows.map((r) => ({ provider: r.provider, is_active: r.is_active, is_test_mode: r.is_test_mode }))),
  });
  return {
    gateway: null,
    error:
      (rows.length === 0
        ? "The SMS gateway list is empty (the server could not find the gateway table)."
        : "No active SMS gateway. Activate one in Admin → SMS Gateways.") +
      (logged ? "" : " The server log could not be written either. Check the server key."),
  };
}

async function sendViaFast2SMS(
  phone: string,
  code: string,
  cfg: SmsConfig,
): Promise<{ ok: boolean; error?: string; raw?: unknown }> {
  const apiKey = cfg.api_key?.trim();
  const senderId = cfg.sender_id?.trim().toUpperCase();
  const route = cfg.route?.trim() || "dlt";
  const template = getTemplate(cfg);
  const templateId = (template?.template_id || cfg.template_id || "").trim();
  const variablesValues = renderVariables(
    template?.variables || cfg.variables_values || cfg.variables,
    code,
  );
  const messageId = (cfg.message_id || "").trim();
  if (!apiKey) return { ok: false, error: "Fast2SMS api_key missing in admin config" };
  if (route === "dlt" && !/^[A-Z0-9]{6}$/.test(senderId || "")) {
    return {
      ok: false,
      error: "Fast2SMS Sender ID must be the exact 6-character DLT-approved header",
    };
  }
  if (route === "dlt" && !templateId && !messageId)
    return { ok: false, error: "Fast2SMS template_id or message_id required for DLT route" };

  const params = new URLSearchParams({
    authorization: apiKey,
    route,
    numbers: phone,
    variables_values: variablesValues,
    flash: "0",
  });
  if (senderId) params.set("sender_id", senderId);
  if (route === "dlt") params.set("message", messageId || templateId);
  else if (messageId) params.set("message_id", messageId);
  else if (templateId) params.set("template_id", templateId);

  const url = `https://www.fast2sms.com/dev/bulkV2?${params.toString()}`;
  try {
    const res = await fetch(url, { method: "GET" });
    const body = await res.text();
    const json = (
      body
        ? (() => {
            try {
              return JSON.parse(body);
            } catch {
              return { raw_text: body };
            }
          })()
        : {}
    ) as { return?: boolean | string; message?: unknown; status_code?: number };
    const accepted = json.return === true || json.return === "true";
    if (!res.ok || !accepted) {
      const msg =
        typeof json.message === "string"
          ? json.message
          : Array.isArray(json.message)
            ? json.message.map(String).join("; ")
            : JSON.stringify(json).slice(0, 300);
      if (/invalid sender id/i.test(msg)) {
        return {
          ok: false,
          error:
            "Fast2SMS invalid sender ID: in Admin SMS settings, enter the same 6-character DLT header that is approved and active in your Fast2SMS account.",
          raw: json,
        };
      }
      return { ok: false, error: `Fast2SMS ${json.status_code ?? res.status}: ${msg}`, raw: json };
    }
    return { ok: true, raw: json };
  } catch (e) {
    return { ok: false, error: `Fast2SMS network: ${(e as Error).message}` };
  }
}

async function sendViaMSG91(
  phone: string,
  code: string,
  cfg: SmsConfig,
): Promise<{ ok: boolean; error?: string; raw?: unknown }> {
  const authKey = cfg.auth_key?.trim();
  const template = getTemplate(cfg);
  const templateId = (template?.template_id || cfg.template_id || "").trim();
  const country = cfg.country?.trim() || "91";
  if (!authKey) return { ok: false, error: "MSG91 auth_key missing in admin config" };
  if (!templateId) return { ok: false, error: "MSG91 template_id missing in admin config" };

  const url = `https://control.msg91.com/api/v5/otp?template_id=${encodeURIComponent(
    templateId,
  )}&mobile=${country}${phone}&otp=${code}`;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { authkey: authKey, "Content-Type": "application/json" },
    });
    const json = (await res.json().catch(() => ({}))) as { type?: string; message?: unknown };
    if (!res.ok || json.type === "error") {
      const msg =
        typeof json.message === "string" ? json.message : JSON.stringify(json).slice(0, 300);
      return { ok: false, error: `MSG91 ${res.status}: ${msg}`, raw: json };
    }
    return { ok: true, raw: json };
  } catch (e) {
    return { ok: false, error: `MSG91 network: ${(e as Error).message}` };
  }
}

type WaProviderRow = {
  id: string;
  provider: string;
  api_base_url: string | null;
  phone_number_id: string | null;
  access_token: string | null;
  default_template: string | null;
  config: unknown;
  is_test_mode: boolean | null;
  assigned_use?: string;
};

async function getWhatsAppOtpProvider(): Promise<WaProviderRow | null> {
  try {
    const admin = dbClient();
    const { data } = await admin
      .from("whatsapp_providers")
      .select("id,provider,api_base_url,phone_number_id,access_token,default_template,config,is_test_mode,assigned_use,priority")
      .eq("is_active", true)
      .order("priority", { ascending: false })
      .limit(10);
    const rows = (data ?? []) as WaProviderRow[];
    const usable = rows.filter((r) => !!r.access_token && !!r.phone_number_id && !r.is_test_mode);
    return usable.find((r) => r.assigned_use === "otp") ?? usable[0] ?? null;
  } catch {
    return null;
  }
}

async function sendViaWhatsApp(
  phone: string,
  code: string,
  p: WaProviderRow,
): Promise<{ ok: boolean; error?: string; raw?: unknown }> {
  const cfg = (p.config ?? {}) as Record<string, string>;
  const base = (p.api_base_url || "https://graph.facebook.com/v20.0").replace(/\/$/, "");
  const templateName = (cfg.otp_template || p.default_template || "").trim();
  if (!templateName) return { ok: false, error: "The WhatsApp OTP template is not set up (Admin → WhatsApp)." };
  const lang = (cfg.otp_template_lang || "en_US").trim();

  const body = {
    messaging_product: "whatsapp",
    to: `91${phone}`,
    type: "template",
    template: {
      name: templateName,
      language: { code: lang },
      components: [
        { type: "body", parameters: [{ type: "text", text: code }] },
        ...(cfg.otp_has_copy_button === "false"
          ? []
          : [{ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] }]),
      ],
    },
  };

  try {
    const res = await fetch(`${base}/${p.phone_number_id}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${p.access_token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    if (!res.ok) {
      return { ok: false, error: `WhatsApp ${res.status}: ${json?.error?.message ?? "Meta API error"}`, raw: json };
    }
    return { ok: true, raw: json };
  } catch (e) {
    return { ok: false, error: `WhatsApp network: ${(e as Error).message}` };
  }
}

export async function checkTestAccountPhone(phone: string) {
  if (phone.length !== 10) return { ok: false as const, is_test_account: false };
  const testAccount = await lookupTestAccount(phone);
  return {
    ok: true as const,
    is_test_account: !!testAccount,
    otp_length: testAccount?.otp_code.length ?? null,
  };
}

async function deliverOtp(
  phone: string,
  code: string,
  channel: "sms" | "whatsapp",
): Promise<{ ok: boolean; error?: string; channel?: "sms" | "whatsapp"; fallback?: boolean }> {
  const wantsWhatsApp = channel === "whatsapp";
  const waProvider = wantsWhatsApp ? await getWhatsAppOtpProvider() : null;
  const { gateway, error: gatewayError } = await getActiveSmsGateway();
  if (!gateway && !waProvider) {
    return { ok: false, error: gatewayError || "No active SMS gateway" };
  }
  if (waProvider) {
    const wa = await sendViaWhatsApp(phone, code, waProvider);
    if (wa.ok) return { ok: true, channel: "whatsapp" };
    if (gateway && !gateway.is_test_mode) {
      const cfg = asSmsConfig(gateway.config);
      const sms =
        gateway.provider === "msg91"
          ? await sendViaMSG91(phone, code, cfg)
          : await sendViaFast2SMS(phone, code, cfg);
      if (sms.ok) return { ok: true, channel: "sms", fallback: true };
      return { ok: false, error: sms.error ?? wa.error ?? "OTP delivery failed" };
    }
    return { ok: false, error: wa.error ?? "WhatsApp OTP failed" };
  }
  if (gateway!.is_test_mode) {
    return { ok: false, error: "SMS test mode is on. Turn it off in Admin SMS settings to send real OTPs." };
  }
  const cfg = asSmsConfig(gateway!.config);
  const sms =
    gateway!.provider === "msg91"
      ? await sendViaMSG91(phone, code, cfg)
      : await sendViaFast2SMS(phone, code, cfg);
  return sms.ok ? { ok: true, channel: "sms" } : { ok: false, error: sms.error ?? "OTP delivery failed" };
}

async function sendOtpWithoutServiceRole(data: z.infer<typeof SendOtpSchema>) {
  const { rememberOtp, DEV_OTP } = await import("./memory.js");
  const phone = data.phone;
  try {
    const testAccount = await lookupTestAccount(phone);
    if (testAccount) {
      rememberOtp(phone, testAccount.otp_code);
      return { ok: true, test_mode: true, test_account: true, otp_code: testAccount.otp_code };
    }
  } catch {
    /* anon read may be blocked */
  }

  const code = String(randomInt(1000, 10000));
  rememberOtp(phone, code);
  const delivered = await deliverOtp(phone, code, data.channel ?? "sms");
  if (delivered.ok) {
    return {
      ok: true,
      test_mode: false,
      channel: delivered.channel ?? data.channel ?? "sms",
      fallback: delivered.fallback,
    };
  }

  rememberOtp(phone, DEV_OTP);
  return {
    ok: true,
    test_mode: true,
    seeded: true,
    otp_code: DEV_OTP,
    channel: data.channel ?? "sms",
  };
}

export async function sendOtp(data: z.infer<typeof SendOtpSchema>, opts?: { exposeCode?: boolean }) {
  const phone = data.phone;
  if (phone.length !== 10) {
    return { ok: false, error: "Invalid 10-digit mobile number" };
  }

  const admin = tryServiceRole();
  const fixed = fixedTestOtp();
  if (fixed) {
    const { rememberOtp } = await import("./memory.js");
    rememberOtp(phone, fixed);
    if (admin) {
      await admin.from("otp_codes").delete().eq("phone", phone).is("verified_at", null);
      await admin.from("otp_codes").insert({
        phone,
        code_hash: hash(fixed, phone),
        provider: "test_bypass",
      });
    }
    return { ok: true, test_mode: true, seeded: true, otp_code: fixed, channel: data.channel ?? "sms" };
  }
  if (!admin) {
    return sendOtpWithoutServiceRole(data);
  }

  try {
  const testAccount = await lookupTestAccount(phone);
  if (testAccount) {
    await admin.from("otp_codes").delete().eq("phone", phone).is("verified_at", null);
    const { error: seedErr } = await admin.from("otp_codes").insert({
      phone,
      code_hash: hash(testAccount.otp_code, phone),
      provider: "test_bypass",
    });
    if (seedErr) {
      return { ok: false, error: "Could not initiate OTP. Try again." };
    }
    await logSystem("otp", "test_bypass", "success", `Test account OTP issued for ${phone}`, {
      phone_last4: phone.slice(-4),
      test_account: true,
      otp_length: testAccount.otp_code.length,
    });
    return { ok: true, test_mode: true, test_account: true, otp_code: testAccount.otp_code };
  }

  const wantsWhatsApp = data.channel === "whatsapp";
  const waProvider = wantsWhatsApp ? await getWhatsAppOtpProvider() : null;
  const { gateway, error: gatewayError } = await getActiveSmsGateway();
  if (!gateway && !waProvider) {
    const { rememberOtp, DEV_OTP, tableMissing } = await import("./memory.js");
    // A dev OTP in the response would let anyone sign in as any phone, so it only exists without a real database.
    if (!hasDatabase() && (tableMissing({ message: gatewayError ?? "" }) || /list is empty|not found|schema cache/i.test(gatewayError ?? ""))) {
      rememberOtp(phone, DEV_OTP);
      return { ok: true, test_mode: true, seeded: true, otp_code: DEV_OTP, channel: data.channel ?? "sms" };
    }
    return {
      ok: false,
      error: gatewayError || "No active SMS gateway. Activate one in Admin → SMS Gateways.",
    };
  }
  if (wantsWhatsApp && !waProvider && gateway) {
    await logSystem("otp", "whatsapp", "error", "WhatsApp OTP provider unavailable — SMS par fallback", {
      phone_last4: phone.slice(-4),
    });
  }
  const channelUsed: "sms" | "whatsapp" = waProvider ? "whatsapp" : "sms";
  const providerLabel = waProvider ? `whatsapp:${waProvider.provider}` : gateway!.provider;

  const sixtySecondsAgo = new Date(Date.now() - 60_000).toISOString();
  const { data: recent } = await admin
    .from("otp_codes")
    .select("created_at")
    .eq("phone", phone)
    .gte("created_at", sixtySecondsAgo)
    .order("created_at", { ascending: false })
    .limit(1);
  if (recent && recent.length > 0) {
    const lastIssued = new Date(recent[0].created_at).getTime();
    const since = Date.now() - lastIssued;
    if (Number.isFinite(lastIssued) && since < 8_000) {
      return {
        ok: false,
        error: "An OTP was just sent. Wait a few seconds, then tap Resend OTP.",
      };
    }
  }

  const code = String(randomInt(1000, 10000));
  const codeHash = hash(code, phone);

  await admin.from("otp_codes").delete().eq("phone", phone).is("verified_at", null);

  const { error: insErr } = await admin.from("otp_codes").insert({
    phone,
    code_hash: codeHash,
    provider: providerLabel,
  });
  if (insErr) {
    await logSystem("otp", providerLabel, "error", `Insert failed: ${insErr.message}`);
    return { ok: false, error: "Could not initiate OTP. Try again." };
  }

  if (!waProvider && gateway!.is_test_mode) {
    await logSystem("otp", providerLabel, "error", "SMS gateway is in test mode; live OTP was not sent", {
      test_mode: true,
    });
    return {
      ok: false,
      error: "SMS test mode is on. Turn it off in Admin SMS settings to send real OTPs.",
    };
  }

  let result: { ok: boolean; error?: string; raw?: unknown };
  if (waProvider) {
    result = await sendViaWhatsApp(phone, code, waProvider);
    if (!result.ok && gateway && !gateway.is_test_mode) {
      await logSystem("sms", providerLabel, "error", result.error ?? "WhatsApp send failed", {
        phone_last4: phone.slice(-4),
        provider_response: asJson(result.raw),
      });
      const cfg = asSmsConfig(gateway.config);
      const smsResult =
        gateway.provider === "msg91"
          ? await sendViaMSG91(phone, code, cfg)
          : await sendViaFast2SMS(phone, code, cfg);
      if (smsResult.ok) {
        await logSystem("sms", gateway.provider, "success", "WhatsApp failed — SMS fallback delivered", {
          phone_last4: phone.slice(-4),
        });
        return {
          ok: true,
          test_mode: false,
          channel: "sms" as const,
          fallback: true,
          ...(opts?.exposeCode ? { otp_code: code } : {}),
        };
      }
      return { ok: false, error: smsResult.error ?? result.error ?? "OTP delivery failed" };
    }
  } else {
    const cfg = asSmsConfig(gateway!.config);
    result =
      gateway!.provider === "msg91"
        ? await sendViaMSG91(phone, code, cfg)
        : await sendViaFast2SMS(phone, code, cfg);
  }

  if (!result.ok) {
    await admin.from("otp_codes").delete().eq("phone", phone).is("verified_at", null);
    await logSystem("sms", providerLabel, "error", result.error ?? "Unknown error", {
      phone_last4: phone.slice(-4),
      provider_response: asJson(result.raw),
    });
    return { ok: false, error: result.error ?? "OTP delivery failed" };
  }

  await logSystem(
    "sms",
    providerLabel,
    "success",
    `OTP delivered to ${phone.slice(-4).padStart(10, "•")}`,
    {
      phone_last4: phone.slice(-4),
      channel: channelUsed,
      provider_response: asJson(result.raw),
    },
  );
  return {
    ok: true,
    test_mode: false,
    channel: channelUsed,
    ...(opts?.exposeCode ? { otp_code: code } : {}),
  };
  } catch (e) {
    const { rememberOtp, DEV_OTP, tableMissing } = await import("./memory.js");
    const msg = e instanceof Error ? e.message : String(e);
    if (!hasDatabase() && (tableMissing({ message: msg }) || /schema cache|does not exist/i.test(msg))) {
      rememberOtp(phone, DEV_OTP);
      return { ok: true, test_mode: true, seeded: true, otp_code: DEV_OTP, channel: data.channel ?? "sms" };
    }
    throw e;
  }
}

export async function verifyOtp(data: z.infer<typeof VerifySchema>) {
  const phone = data.phone;
  const code = data.code;
  const { checkMemOtp, DEV_OTP } = await import("./memory.js");
  const admin = tryServiceRole();
  const fixed = fixedTestOtp();
  if (fixed && code === fixed) {
    if (!admin) return { ok: true as const, test_mode: true, seeded: true, memory: true };
    // Profile submit (/register) requires a verified otp_codes row — mark it here.
    await markLatestOtpVerified(phone);
    const session = await issuePhoneSession(phone);
    return { ok: true as const, test_mode: true, seeded: true, ...session };
  }
  if (!admin) {
    if (code !== DEV_OTP && !checkMemOtp(phone, code)) {
      return { ok: false as const, error: "Wrong OTP" };
    }
    return { ok: true as const, test_mode: true, seeded: true, memory: true };
  }
  try {
  const testAccount = await lookupTestAccount(phone);
  if (testAccount) {
    if (code !== testAccount.otp_code) return { ok: false as const, error: "Wrong OTP" };
    await markLatestOtpVerified(phone);
    await logSystem("otp", "test_bypass", "success", `Test account OTP verified for ${phone}`, {
      phone_last4: phone.slice(-4),
      test_account: true,
    });
    const session = await issuePhoneSession(phone);
    return { ok: true as const, test_mode: true, test_account: true, ...session };
  }

  const { data: rows, error } = await admin
    .from("otp_codes")
    .select("id, code_hash, expires_at, attempts, verified_at")
    .eq("phone", phone)
    .is("verified_at", null)
    .order("created_at", { ascending: false })
    .limit(1);
  if (error) {
    await logSystem("otp", "verify", "error", `OTP lookup failed: ${error.message}`, { phone_last4: phone.slice(-4) });
    return { ok: false as const, error: "Could not verify the OTP. Try again." };
  }
  const row = rows?.[0];
  if (!row) return { ok: false as const, error: "No active OTP — request a new one" };

  if (new Date(row.expires_at).getTime() < Date.now()) {
    return { ok: false as const, error: "OTP expired — request a new one" };
  }
  if ((row.attempts ?? 0) >= 5) {
    return { ok: false as const, error: "Too many attempts — request a new OTP" };
  }

  if (row.code_hash !== hash(code, phone)) {
    await admin
      .from("otp_codes")
      .update({ attempts: (row.attempts ?? 0) + 1 })
      .eq("id", row.id);
    return { ok: false as const, error: "Wrong OTP" };
  }

  await admin
    .from("otp_codes")
    .update({ verified_at: new Date().toISOString() })
    .eq("id", row.id);

  const session = await issuePhoneSession(phone);
  return { ok: true as const, test_mode: false, ...session };
  } catch (e) {
    console.error("[otp] verify failed:", e instanceof Error ? e.message : e);
    return { ok: false as const, error: "Could not verify the OTP. Try again." };
  }
}

export async function finalizeCustomerRegistration(data: z.infer<typeof FinalizeCustomerSchema>) {
  const admin = getServiceRoleClient();
  const phone = data.phone;
  const { tableMissing } = await import("./memory.js");
  const { data: verifiedRows, error: otpErr } = await admin
    .from("otp_codes")
    .select("id, verified_at")
    .eq("phone", phone)
    .not("verified_at", "is", null)
    .order("verified_at", { ascending: false })
    .limit(1);
  const skipOtpTable = !!otpErr && tableMissing(otpErr);
  if (otpErr && !skipOtpTable) {
    const msg = String((otpErr as { message?: string }).message ?? otpErr);
    if (/connection slots|too many clients|remaining connection/i.test(msg)) {
      return { ok: false as const, error: "Server is busy — wait a moment and try again" };
    }
    return { ok: false as const, error: "Could not check the OTP" };
  }
  if (!skipOtpTable) {
    const verifiedRow = verifiedRows?.[0];
    if (!verifiedRow) return { ok: false as const, error: "Verify your mobile number with the OTP first" };
    const verifiedAt = verifiedRow.verified_at ? new Date(verifiedRow.verified_at).getTime() : 0;
    if (!verifiedAt || Date.now() - verifiedAt > 15 * 60 * 1000) {
      return { ok: false as const, error: "Session expired — please re-verify your OTP" };
    }
  }

  const payload = {
    name: data.name.trim(),
    gender: data.gender?.trim() || null,
    phone,
    email: data.email?.trim() || null,
    address: data.address.trim(),
    verified: true,
    status: "active",
    signup_method: "phone_otp",
  };
  let authUser: { userId: string; email: string; password: string };
  try {
    authUser = await ensurePhoneAuthUser(phone);
  } catch (e) {
    return { ok: false as const, error: (e as Error).message || "Could not create the login session" };
  }

  const { error } = await admin.rpc("save_customer_profile_as_user", {
    _uid: authUser.userId,
    _name: payload.name,
    _gender: payload.gender ?? "",
    _phone: payload.phone,
    _email: payload.email || authUser.email,
    _address: payload.address,
  });
  if (error) {
    const { error: upsertErr } = await admin.from("customers").upsert(
      {
        user_id: authUser.userId,
        name: payload.name,
        gender: payload.gender,
        phone: payload.phone,
        email: payload.email || authUser.email,
        address: payload.address,
      },
      { onConflict: "user_id" },
    );
    if (upsertErr && !tableMissing(upsertErr)) return { ok: false as const, error: upsertErr.message };
  }

  try {
    const session = await issuePhoneSession(phone);
    return { ok: true as const, customer_id: authUser.userId, ...session };
  } catch (e) {
    return { ok: false as const, error: (e as Error).message || "Could not start the login session" };
  }
}
