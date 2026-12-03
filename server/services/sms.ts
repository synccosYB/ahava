/**
 * Transactional SMS via Twilio — the texting channel for employees who have no
 * email on file. Mirrors email.ts: non-throwing, and a safe no-op when the
 * service isn't configured (so nothing breaks in dev / before the Twilio secrets
 * are set in production).
 *
 * Production config (Twilio console → set as secrets):
 *   TWILIO_ACCOUNT_SID   - the account SID (starts "AC...")
 *   TWILIO_AUTH_TOKEN    - the account auth token
 *   TWILIO_FROM_NUMBER   - a Twilio phone number in E.164, e.g. +15551234567
 */
export interface SmsServiceStatus {
  configured: boolean;
  provider: string | null;
  reason?: string;
}

export interface SmsResult {
  ok: boolean;
  provider: string;
  error?: string;
}

const PROVIDER = "twilio";
const TWILIO_BASE = "https://api.twilio.com/2010-04-01/Accounts";

function getEnv() {
  return {
    accountSid: process.env.TWILIO_ACCOUNT_SID?.trim() || null,
    authToken: process.env.TWILIO_AUTH_TOKEN?.trim() || null,
    fromNumber: process.env.TWILIO_FROM_NUMBER?.trim() || null,
  };
}

export function getSmsServiceStatus(): SmsServiceStatus {
  const env = getEnv();
  if (!env.accountSid) return { configured: false, provider: PROVIDER, reason: "TWILIO_ACCOUNT_SID is not set" };
  if (!env.authToken) return { configured: false, provider: PROVIDER, reason: "TWILIO_AUTH_TOKEN is not set" };
  if (!env.fromNumber) return { configured: false, provider: PROVIDER, reason: "TWILIO_FROM_NUMBER is not set" };
  return { configured: true, provider: PROVIDER };
}

/**
 * Best-effort E.164 normalization. Phone numbers are entered free-form, so we
 * strip formatting and assume a US (+1) number when 10 digits are given. Returns
 * null when there aren't enough digits to be a usable number.
 */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (trimmed.startsWith("+")) {
    const d = trimmed.slice(1).replace(/\D/g, "");
    return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
  }
  const d = trimmed.replace(/\D/g, "");
  if (d.length === 10) return `+1${d}`;
  if (d.length === 11 && d.startsWith("1")) return `+${d}`;
  return d.length >= 8 && d.length <= 15 ? `+${d}` : null;
}

/**
 * Send one SMS. Non-throwing; returns ok:false with a reason when the service
 * isn't configured or the number is unusable. Never throws to the caller.
 */
export async function sendSms(to: string | null | undefined, body: string): Promise<SmsResult> {
  const env = getEnv();
  if (!env.accountSid || !env.authToken || !env.fromNumber) {
    return { ok: false, provider: PROVIDER, error: "SMS service not configured" };
  }
  const normalized = normalizePhone(to);
  if (!normalized) {
    return { ok: false, provider: PROVIDER, error: "No valid recipient phone number" };
  }
  try {
    const auth = Buffer.from(`${env.accountSid}:${env.authToken}`).toString("base64");
    const res = await fetch(`${TWILIO_BASE}/${env.accountSid}/Messages.json`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `Basic ${auth}`,
      },
      body: new URLSearchParams({ To: normalized, From: env.fromNumber, Body: body }).toString(),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, provider: PROVIDER, error: `Twilio ${res.status}: ${text.slice(0, 200)}` };
    }
    return { ok: true, provider: PROVIDER };
  } catch (err) {
    return { ok: false, provider: PROVIDER, error: (err as Error).message };
  }
}
