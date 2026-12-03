/**
 * Early clock-in schedule cap (fingerprint / offline clocks).
 *
 * A live web/kiosk clock-in can be rejected up front when it's too early
 * (policyEnforcement.enforceClockIn). A fingerprint punch can't — the CompuMatic
 * device records it offline and the system only sees it later. So instead of
 * blocking, we handle it logically: when a fingerprint clock-in lands earlier
 * than the employee's scheduled start (beyond the early-clock-in window), we
 *
 *   1) notify the employee (email, or text if they have no email) that their
 *      paid time will count from the scheduled start, and
 *   2) ONLY IF that notice went out, cap the paid start at the scheduled time by
 *      setting roundedClockIn (the single pay-basis every hours path reads:
 *      clock-out, ledger, reports). The actual clockIn is left untouched for the
 *      record.
 *
 * If we can't reach the employee (no email/phone, or provider not configured) we
 * do NOT cap — by law the worked time is owed unless the employee was notified —
 * and we raise a system alert so an admin can follow up. Clock-OUT is never
 * capped: time past the scheduled end is worked time and feeds weekly overtime.
 */
import { localTimeParts } from "../scheduleWarning";
import { DEFAULT_ATTENDANCE_RULES, getEffectivePolicy } from "../policyEngine";
import { storage } from "../storage";
import { notifyEmployee, type NotifyChannel } from "./notify";
import { logger } from "../lib/logger";
import type { User } from "@shared/schema";

export interface ScheduleCapDecision {
  /** The punch is early beyond the allowed window → its paid start should be capped. */
  shouldCap: boolean;
  /** Whole minutes the punch is before the scheduled start (0 when not early). */
  earlyMinutes: number;
}

/**
 * Pure decision: should an early clock-in be capped? All inputs are
 * minutes-since-midnight in the employee's local timezone. Caps when the punch
 * is earlier than the scheduled start by MORE than the allowed early window.
 */
export function decideScheduleCap(opts: {
  punchLocalMinutes: number;
  scheduledStartMinutes: number;
  earlyWindowMinutes: number;
}): ScheduleCapDecision {
  const early = opts.scheduledStartMinutes - opts.punchLocalMinutes;
  return { shouldCap: early > opts.earlyWindowMinutes, earlyMinutes: early > 0 ? Math.round(early) : 0 };
}

/** Format minutes-since-midnight as a 12-hour clock time, e.g. 540 → "9:00 AM". */
export function formatMinutesOfDay(minutes: number): string {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  let h = Math.floor(m / 60);
  const ampm = h < 12 ? "AM" : "PM";
  h = h % 12 || 12;
  return `${h}:${String(m % 60).padStart(2, "0")} ${ampm}`;
}

export interface EarlyCapResult {
  capped: boolean;
  notified: NotifyChannel | null;
  earlyMinutes: number;
}

/**
 * Apply the early-clock-in cap to a just-ingested fingerprint clock-in. Safe to
 * call for any clock-in — it no-ops when the employee has no active schedule for
 * that day or the punch isn't early beyond the window. Never throws.
 */
export async function applyEarlyClockInCap(
  user: User,
  punch: { punchLogId: string; punchAt: Date; timezone: string },
): Promise<EarlyCapResult> {
  try {
    const { dayOfWeek, minutes: punchLocalMin } = localTimeParts(punch.punchAt, punch.timezone);
    const schedule = await storage.getEmployeeScheduleByDay(user.id, dayOfWeek);
    if (!schedule || schedule.isActive === false || !schedule.startTime) {
      return { capped: false, notified: null, earlyMinutes: 0 };
    }
    const [sh, sm] = schedule.startTime.split(":").map(Number);
    if (Number.isNaN(sh) || Number.isNaN(sm)) return { capped: false, notified: null, earlyMinutes: 0 };
    const scheduledStartMinutes = sh * 60 + sm;

    const attendance = await getEffectivePolicy(user.companyId ?? null, user.id, "attendance", user);
    const rules = (attendance?.rules ?? {}) as Record<string, any>;
    const earlyWindow =
      rules.earlyClockInWindowMinutes ?? rules.gracePeriodMinutes ?? DEFAULT_ATTENDANCE_RULES.gracePeriodMinutes;

    const decision = decideScheduleCap({ punchLocalMinutes: punchLocalMin, scheduledStartMinutes, earlyWindowMinutes: earlyWindow });
    if (!decision.shouldCap) return { capped: false, notified: null, earlyMinutes: 0 };

    // Scheduled-start instant = the punch shifted forward by how early it was.
    // Same local morning, so this crosses no DST boundary.
    const cappedAt = new Date(punch.punchAt.getTime() + decision.earlyMinutes * 60_000);
    const name = `${user.firstName ?? ""} ${user.lastName ?? ""}`.trim() || "there";
    const schedStr = formatMinutesOfDay(scheduledStartMinutes);
    const punchStr = formatMinutesOfDay(punchLocalMin);

    const sent = await notifyEmployee(user, {
      subject: "Your shift hasn't started yet",
      text: `Hi ${name}, you clocked in at ${punchStr}, before your scheduled start of ${schedStr}. Your paid time today will be counted from ${schedStr}.`,
      sms: `You clocked in at ${punchStr}, before your ${schedStr} shift start — your paid time today counts from ${schedStr}.`,
    });

    if (sent.ok && sent.channel !== "none") {
      await storage.updatePunchLog(punch.punchLogId, { roundedClockIn: cappedAt });
      logger.info("Early clock-in capped to schedule", {
        source: "schedule-cap",
        employeeId: user.id,
        punchLogId: punch.punchLogId,
        earlyMinutes: decision.earlyMinutes,
        channel: sent.channel,
      });
      return { capped: true, notified: sent.channel, earlyMinutes: decision.earlyMinutes };
    }

    // Couldn't notify → the early time is owed (legal). Pay it; flag for an admin.
    await storage
      .createSystemAlert({
        type: "early_clock_in_uncapped",
        severity: "medium",
        status: "open",
        employeeId: user.id,
        message: `${name} clocked in ${decision.earlyMinutes} min early (${punchStr}, scheduled ${schedStr}) but couldn't be notified — paid from the actual punch. Add an email or phone to enable auto-capping.`,
        details: {
          punchLogId: punch.punchLogId,
          earlyMinutes: decision.earlyMinutes,
          scheduledStart: schedStr,
          actualPunch: punchStr,
          reason: sent.error ?? "no reachable contact method",
        },
      })
      .catch(() => {});
    return { capped: false, notified: null, earlyMinutes: decision.earlyMinutes };
  } catch (err) {
    logger.warn("Early clock-in cap failed", { source: "schedule-cap", employeeId: user.id, err });
    return { capped: false, notified: null, earlyMinutes: 0 };
  }
}
