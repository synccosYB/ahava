/**
 * Overtime over-count audit (READ-ONLY).
 *
 * Lists, for a payroll period, each employee whose overtime CHANGES under the
 * weekly-only rule (migration 0095): their current/live overtime vs. the
 * weekly-only overtime (hours over 40 per Thu–Wed workweek, counting ALL actual
 * worked hours regardless of schedule), and the difference.
 *
 *   • delta > 0  → OVER-counted today (daily OT that will go away once fixed)
 *   • delta < 0  → UNDER-counted today (e.g. someone who worked unscheduled days,
 *                  whose hours were being dropped from the weekly 40h threshold)
 *
 * Intended to be run BEFORE the fix is deployed, so "current OT" reflects the old
 * daily-overtime behavior. After the fix is live, current OT already equals
 * weekly-only and every delta is ~0 (which is itself a good post-deploy check).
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

/**
 * Weekly-only overtime for a set of per-day worked hours: no daily OT, and ALL
 * worked hours count toward the weekly threshold (holidayOtExclusion off, so
 * isHoliday is irrelevant). Reuses the real payroll engine so it matches what
 * production computes after migration 0095. Exported for testing.
 */
export function weeklyOnlyOvertimeFor(
  entries: { date: string; totalHours: number | null }[],
  policy: PayCalcPolicy,
): number {
  const weeklyPolicy: PayCalcPolicy = { ...policy, otThresholdDaily: null, holidayOtExclusion: false };
  const days = entries
    .filter((e) => (e.totalHours ?? 0) > 0)
    .map((e) => ({ date: e.date, hours: e.totalHours as number, isHoliday: false }));
  return round2(computeWeeklyHours(days, weeklyPolicy).summary.overtimeHours || 0);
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

  type Row = { name: string; email: string | null; total: number; oldOT: number; newOT: number; delta: number };
  const rows: Row[] = [];
  let migrationApplied: boolean | null = null;
  let errors = 0;

  for (const u of active) {
    try {
      const policy = await resolvePayCalcPolicy(u);
      if (migrationApplied === null) migrationApplied = policy.otThresholdDaily == null;

      const ts = await buildEmployeeTimesheet(u, start, end);
      const oldOT = round2(ts.totals.overtimeHours || 0);

      // Weekly-only recompute via the REAL engine: no daily OT, all worked hours
      // count toward the weekly threshold (holidayOtExclusion off → isHoliday is
      // irrelevant, so false is exact here).
      const newOT = weeklyOnlyOvertimeFor(ts.entries, policy);

      const delta = round2(oldOT - newOT);
      if (Math.abs(delta) >= 0.01) {
        rows.push({ name: `${u.firstName ?? ""} ${u.lastName ?? ""}`.trim() || u.email || u.id, email: u.email, total: round2(ts.totals.totalHours || 0), oldOT, newOT, delta });
      }
    } catch (e) {
      errors++;
      console.error(`  ! skipped ${u.email ?? u.id}: ${(e as Error).message}`);
    }
  }

  rows.sort((a, b) => b.delta - a.delta);

  console.log(`\nOvertime over-count audit — ${start} to ${end}`);
  console.log(`Scanned ${active.length} active employees.` + (errors ? ` (${errors} skipped on error)` : ""));
  if (migrationApplied) {
    console.log("NOTE: this database already has the weekly-only fix applied, so 'current OT' is\nalready weekly-only and deltas should be ~0. Run against the PRE-fix database to\nsee the over-counts.");
  }
  console.log("");

  if (rows.length === 0) {
    console.log("No employees have an overtime change for this period.");
    return;
  }

  console.log(pad("Employee", 28) + pad("Total", 11) + pad("Current OT", 13) + pad("Weekly-only", 13) + "Change");
  console.log("-".repeat(78));
  for (const r of rows) {
    const change = (r.delta > 0 ? "-" : "+") + fmtHm(Math.abs(r.delta)) + (r.delta > 0 ? "  (over)" : "  (under)");
    console.log(pad(r.name, 28) + pad(fmtHm(r.total), 11) + pad(fmtHm(r.oldOT), 13) + pad(fmtHm(r.newOT), 13) + change);
  }
  console.log("-".repeat(78));

  const over = rows.filter((r) => r.delta > 0);
  const under = rows.filter((r) => r.delta < 0);
  const overSum = round2(over.reduce((s, r) => s + r.delta, 0));
  const underSum = round2(under.reduce((s, r) => s + Math.abs(r.delta), 0));
  console.log(`OVER-counted:  ${over.length} employees, ${fmtHm(overSum)} of overtime to be removed.`);
  console.log(`UNDER-counted: ${under.length} employees, ${fmtHm(underSum)} of overtime to be added.`);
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
