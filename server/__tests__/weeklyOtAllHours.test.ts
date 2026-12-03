/**
 * Regression for the production overtime bug: an employee who worked 54h34m in
 * one Thu–Wed week showed only 0h56m overtime instead of 14h34m, because her
 * non-scheduled days (Thu/Fri) were dropped from the weekly 40h threshold by a
 * stale stored holidayOtExclusion=true.
 *
 * resolvePayCalcPolicy now forces holidayOtExclusion OFF for live computations,
 * so ALL actual worked hours count toward the weekly threshold regardless of the
 * stored value. This test seeds the stored Default PTO policy with
 * holidayOtExclusion=true (the prod state), gives the employee a partial
 * schedule, and asserts the weekly OT is still (total − 40).
 *
 * Run: `npx tsx server/__tests__/weeklyOtAllHours.test.ts` (needs DATABASE_URL + seed).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq, and } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { users, punchLogs, employeeSchedules, attendanceLedger, policies, policyTypes, policyRules } from "@shared/schema";
import { buildEmployeeTimesheet } from "../timesheetService";
import { resolvePayCalcPolicy } from "../payrollEngine";

const stamp = `wk-allhrs-${Date.now().toString(36)}`;
// Nov 26 2026 = Thu (workweek start): Thu..Wed is one workweek.
const DAYS = [
  { date: "2026-11-26", inH: "11:32", outH: "17:43" }, // Thu 6h11m (NOT scheduled)
  { date: "2026-11-27", inH: "07:45", outH: "15:11" }, // Fri 7h26m (NOT scheduled)
  { date: "2026-11-29", inH: "08:39", outH: "17:50" }, // Sun 9h11m
  { date: "2026-11-30", inH: "10:13", outH: "20:31" }, // Mon 10h18m
  { date: "2026-12-01", inH: "09:50", outH: "20:22" }, // Tue 10h32m
  { date: "2026-12-02", inH: "09:26", outH: "20:22" }, // Wed 10h56m
];
function at(date: string, hm: string): Date {
  return new Date(`${date}T${hm}:00Z`);
}

test("weekly OT counts all worked hours even with a stored holidayOtExclusion=true", async (t) => {
  // Find the system-default PTO policy's rules row.
  const [ptoType] = await db.select().from(policyTypes).where(eq(policyTypes.key, "pto"));
  assert.ok(ptoType, "pto policy type exists");
  const [ptoPolicy] = await db.select().from(policies)
    .where(and(eq(policies.policyTypeId, ptoType.id), eq(policies.isSystemDefault, true)));
  assert.ok(ptoPolicy, "system default PTO policy exists");
  const [ruleRow] = await db.select().from(policyRules).where(eq(policyRules.policyId, ptoPolicy.id));
  assert.ok(ruleRow, "default PTO policy has a rules row");
  const originalRules = ruleRow.rules;

  const admin = await storage.getUser("admin-dev-001");
  const [emp] = await db.insert(users).values({
    email: `${stamp}@example.invalid`, firstName: "Weekly", lastName: stamp,
    role: "employee", companyId: admin?.companyId ?? null,
  }).returning();

  t.after(async () => {
    // Restore the default PTO rules exactly as they were.
    await db.update(policyRules).set({ rules: originalRules }).where(eq(policyRules.id, ruleRow.id)).catch(() => {});
    await db.delete(attendanceLedger).where(eq(attendanceLedger.employeeId, emp.id)).catch(() => {});
    await db.delete(punchLogs).where(eq(punchLogs.employeeId, emp.id)).catch(() => {});
    await db.delete(employeeSchedules).where(eq(employeeSchedules.employeeId, emp.id)).catch(() => {});
    await db.delete(users).where(eq(users.id, emp.id)).catch(() => {});
  });

  // Simulate the production state: stored holidayOtExclusion = true.
  await db.update(policyRules)
    .set({ rules: { ...(originalRules as Record<string, unknown>), holidayOtExclusion: true } })
    .where(eq(policyRules.id, ruleRow.id));

  // Partial schedule: Sun/Mon/Tue/Wed only — Thu/Fri are non-scheduled.
  for (const dow of [0, 1, 2, 3]) {
    await db.insert(employeeSchedules).values({ employeeId: emp.id, dayOfWeek: dow, startTime: "08:00", endTime: "21:00", isActive: true });
  }
  for (const d of DAYS) {
    const ci = at(d.date, d.inH), co = at(d.date, d.outH);
    const hours = Math.round(((co.getTime() - ci.getTime()) / 3_600_000) * 100) / 100;
    await storage.createPunchLog({ employeeId: emp.id, workDate: d.date, clockIn: ci, clockOut: co, hoursWorked: hours, status: "completed", source: "biometric", approved: true });
  }

  const empUser = (await storage.getUser(emp.id))!;

  // The live resolver forces holidayOtExclusion off despite the stored true.
  const policy = await resolvePayCalcPolicy(empUser);
  assert.equal(policy.holidayOtExclusion, false, "live resolver forces holidayOtExclusion off");

  const r = await buildEmployeeTimesheet(empUser, "2026-11-26", "2026-12-02");
  const expectedOt = Math.round((r.totals.totalHours - 40) * 100) / 100;
  assert.ok(r.totals.totalHours > 50, `sanity: total hours ~54 (got ${r.totals.totalHours})`);
  assert.ok(
    Math.abs(r.totals.overtimeHours - expectedOt) < 0.05,
    `weekly OT should be total-40 (${expectedOt}), got ${r.totals.overtimeHours} — Thu/Fri must not be dropped`,
  );
});
