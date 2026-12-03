/**
 * Unified employee notification: reach an employee on their best available
 * channel. Email (Resend) when they have an email on file; otherwise a text
 * (Twilio SMS) to their phone. No-op when they have neither contact method, or
 * when the chosen provider isn't configured — callers log/handle the result but
 * nothing throws.
 *
 * This is the single entry point for employee-facing notifications (e.g. the
 * schedule / early-punch "your time starts counting at ..." notice), so the
 * email-vs-text routing lives in exactly one place.
 */
import { sendEmail } from "./email";
import { sendSms, normalizePhone } from "./sms";
import type { User } from "@shared/schema";

export type NotifyChannel = "email" | "sms" | "none";

export interface NotifyResult {
  channel: NotifyChannel;
  ok: boolean;
  error?: string;
}

export interface NotifyMessage {
  /** Email subject (ignored by SMS). */
  subject: string;
  /** Plain-text body — used for email, and for SMS when `sms` isn't given. */
  text: string;
  /** Optional HTML body for email; defaults to the escaped text. */
  html?: string;
  /** Optional shorter body for SMS (texts should be concise); defaults to text. */
  sms?: string;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]!),
  );
}

/** Which channel we'd use for this employee, without sending. */
export function channelFor(employee: Pick<User, "email" | "phone">): NotifyChannel {
  if (employee.email && employee.email.trim()) return "email";
  if (normalizePhone(employee.phone)) return "sms";
  return "none";
}

/**
 * Notify an employee. Email if they have one; otherwise text their phone; else
 * no-op. Returns which channel was used and whether it was actually delivered.
 */
export async function notifyEmployee(
  employee: Pick<User, "email" | "phone" | "firstName" | "lastName">,
  msg: NotifyMessage,
): Promise<NotifyResult> {
  const channel = channelFor(employee);
  if (channel === "email") {
    const r = await sendEmail({
      to: employee.email as string,
      subject: msg.subject,
      text: msg.text,
      html: msg.html ?? `<p>${escapeHtml(msg.text)}</p>`,
    });
    return { channel, ok: r.ok, error: r.error };
  }
  if (channel === "sms") {
    const r = await sendSms(employee.phone, msg.sms ?? msg.text);
    return { channel, ok: r.ok, error: r.error };
  }
  return { channel: "none", ok: false, error: "employee has no email or phone on file" };
}
