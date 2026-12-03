/**
 * Overtime over-count audit (READ-ONLY).
 *
 * For a payroll period, lists each employee whose overtime DIFFERS between the
 * old daily-overtime rule and the new weekly-only rule (migration 0095):
 *
 *   • delta > 0  → OVER-counted under the old rule (daily OT that should not have
 *                  applied — the main thing to catch before a batch goes out).
 *   • delta < 0  → UNDER-counted under the old rule (e.g. someone who worked
 *                  unscheduled days, whose hours were being dropped from the
 *                  weekly 40h threshold).
 *
 * It RECONSTRUCTS both figures from the SAME current worked-hours data, so it
 * works even AFTER the fix is live: migration 0095 changed only policy values,
 * not anyone's punches, hours, or schedules. The old rule is reconstructed as
 * the Default Attendance Policy's pre-fix values (daily threshold 8h,
 * holiday-OT-exclusion on); the new rule is weekly-only with all hours counted.
 * No pre-migration database snapshot is required.
 *
 * It writes NOTHING — pure reporting. Safe to run against production.
 *
 * Usage:
 *   DATABASE_URL=... BIOMETRIC_ENCRYPTION_KEY=... \
 *     npx tsx scripts/ot-overcount-audit.ts <start YYYY-MM-DD> <end YYYY-MM-DD>
 */
import { fileURLToPath } from "node:url";
import { storage } from "../server/storage";
import { buildEmployeeTimesheet } from "../server/timesheetService";
import { resolvePayCalcPolicy, computeWeeklyHours, round2, type PayCalcPolicy } from "../server/payrollEngine";

/** The Default Attendance Policy's daily OT threshold before migration 0095. */
export const PRE_FIX_DAILY_OT_THRESHOLD = 8;

function utcDayOfWeek(dateStr: string): number {
  return new Date(`${dateStr}T00:00:00Z`).getUTCDay();
}

/** Total premium (overtime + double-time) hours a policy books for these days. */
function premiumHours(days: { date: string; hours: number; isHoliday: boolean }[], policy: PayCalcPolicy): number {
  const s = computeWeeklyHours(days, policy).summary;
  return round2((s.overtimeHours || 0) + (s.doubleTimeHours || 0));
}

/**
 * Reconstruct the old (daily) vs new (weekly-only) overtime for one employee's
 * per-day worked hours, using their schedule to decide which days are
 * "holidays" (non-scheduled). Exported for testing.
 */
export function reconstructOvertime(
  entries: { date: string; totalHours: number | null }[],
  scheduledDays: number[],
  policy: PayCalcPolicy,
): { oldOT: number; newOT: number; delta: number; totalHours: number } {
  const days = entries
    .filter((e) => (e.totalHours ?? 0) > 0)
    .map((e) => ({
      date: e.date,
      hours: e.totalHours as number,
      // A day is a "holiday" (non-worked per the schedule) only when the employee
      // HAS a schedule and this weekday isn't in it — same rule the ledger uses.
      isHoliday: scheduledDays.length > 0 && !scheduledDays.includes(utcDayOfWeek(e.date)),
    }));
  const totalHours = round2(days.reduce((s, d) => s + d.hours, 0));
  const oldPolicy: PayCalcPolicy = { ...policy, otThresholdDaily: PRE_FIX_DAILY_OT_THRESHOLD, holidayOtExclusion: true };
  const newPolicy: PayCalcPolicy = { ...policy, otThresholdDaily: null, holidayOtExclusion: false };
  const oldOT = premiumHours(days, oldPolicy);
  const newOT = premiumHours(days, newPolicy);
  return { oldOT, newOT, delta: round2(oldOT - newOT), totalHours };
}

function fmtHm(hours: number): string {
  const sign = hours < 0 ? "-" : "";
  const total = Math.round(Math.abs(hours) * 60);
  return `${sign}${Math.floor(total / 60)}h ${String(total % 60).padStart(2, "0")}m`;
}

function pad(s: string, n: number): string {
  return s.length >= n ? s : s + " ".repeat(n - s.length);
}

async function main() {
  const [start, end] = process.argv.slice(2);
  if (!start || !end || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) {
    console.error("Usage: npx tsx scripts/ot-overcount-audit.ts <start YYYY-MM-DD> <end YYYY-MM-DD>");
    process.exit(1);
  }

  const users = await storage.getAllUsers();
  const active = users.filter((u) => !u.deactivatedAt);

  type Row = { name: string; total: number; oldOT: number; newOT: number; delta: number };
  const rows: Row[] = [];
  let errors = 0;

  for (const u of active) {
    try {
      const policy = await resolvePayCalcPolicy(u);
      // persistLedger:false keeps this a pure read — no ledger write-through.
      const ts = await buildEmployeeTimesheet(u, start, end, new Date(), { persistLedger: false });
      const schedules = await storage.getEmployeeSchedules(u.id);
      const scheduledDays = schedules.filter((s) => s.isActive).map((s) => s.dayOfWeek);

      const { oldOT, newOT, delta, totalHours } = reconstructOvertime(ts.entries, scheduledDays, policy);
      if (Math.abs(delta) >= 0.01) {
        rows.push({ name: `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email || u.id, total: totalHours, oldOT, newOT, delta });
      }
    } catch (e) {
      errors++;
      console.error(`  ! skipped ${u.email ?? u.id}: ${(e as Error).message}`);
    }
  }

  rows.sort((a, b) => b.delta - a.delta);

  console.log(`\nOvertime over-count audit — ${start} to ${end}`);
  console.log(`Scanned ${active.length} active employees.` + (errors ? ` (${errors} skipped on error)` : ""));
  console.log("Old rule = daily OT (>8h/day) + holiday-exclusion; New rule = weekly-only (>40h/week, all hours).\n");

  if (rows.length === 0) {
    console.log("No employees have an overtime change for this period.");
    return;
  }

  console.log(pad("Employee", 28) + pad("Total", 11) + pad("Old OT", 12) + pad("New OT", 12) + "Change");
  console.log("-".repeat(80));
  for (const r of rows) {
    const change = (r.delta > 0 ? "-" : "+") + fmtHm(Math.abs(r.delta)) + (r.delta > 0 ? "  (was over)" : "  (was under)");
    console.log(pad(r.name, 28) + pad(fmtHm(r.total), 11) + pad(fmtHm(r.oldOT), 12) + pad(fmtHm(r.newOT), 12) + change);
  }
  console.log("-".repeat(80));

  const over = rows.filter((r) => r.delta > 0);
  const under = rows.filter((r) => r.delta < 0);
  const overSum = round2(over.reduce((s, r) => s + r.delta, 0));
  const underSum = round2(under.reduce((s, r) => s + Math.abs(r.delta), 0));
  console.log(`OVER-counted:  ${over.length} employees, ${fmtHm(overSum)} of overtime that the old rule wrongly added.`);
  console.log(`UNDER-counted: ${under.length} employees, ${fmtHm(underSum)} of overtime the old rule missed.`);
}

// Only run when invoked directly (not when imported by a test).
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main()
    .then(() => process.exit(0))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
}
