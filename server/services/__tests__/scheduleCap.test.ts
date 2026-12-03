/**
 * Early clock-in schedule cap. The pure decision (is the punch early enough to
 * cap?) is unit-tested; the DB path verifies that when the employee can't be
 * notified we do NOT cap (pay is owed) and an admin alert is raised instead.
 *
 * Run: `npx tsx server/services/__tests__/scheduleCap.test.ts` (needs DATABASE_URL + seed).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db } from "../../db";
import { storage } from "../../storage";
import { users, punchLogs, employeeSchedules, systemAlerts } from "@shared/schema";
import { decideScheduleCap, formatMinutesOfDay, applyEarlyClockInCap } from "../scheduleCap";

test("decideScheduleCap: caps only when early beyond the window", () => {
  // Scheduled 9:00 (540). Window 5 min.
  assert.deepEqual(decideScheduleCap({ punchLocalMinutes: 420, scheduledStartMinutes: 540, earlyWindowMinutes: 5 }), { shouldCap: true, earlyMinutes: 120 }); // 7:00 → 2h early
  assert.deepEqual(decideScheduleCap({ punchLocalMinutes: 533, scheduledStartMinutes: 540, earlyWindowMinutes: 5 }), { shouldCap: true, earlyMinutes: 7 });   // 8:53 → 7m early (> 5)
  assert.deepEqual(decideScheduleCap({ punchLocalMinutes: 537, scheduledStartMinutes: 540, earlyWindowMinutes: 5 }), { shouldCap: false, earlyMinutes: 3 });  // 8:57 → within window
  assert.deepEqual(decideScheduleCap({ punchLocalMinutes: 540, scheduledStartMinutes: 540, earlyWindowMinutes: 5 }), { shouldCap: false, earlyMinutes: 0 });  // on time
  assert.deepEqual(decideScheduleCap({ punchLocalMinutes: 600, scheduledStartMinutes: 540, earlyWindowMinutes: 5 }), { shouldCap: false, earlyMinutes: 0 });  // late → never caps
});

test("formatMinutesOfDay: 12-hour clock", () => {
  assert.equal(formatMinutesOfDay(540), "9:00 AM");
  assert.equal(formatMinutesOfDay(0), "12:00 AM");
  assert.equal(formatMinutesOfDay(720), "12:00 PM");
  assert.equal(formatMinutesOfDay(1290), "9:30 PM");
});

test("applyEarlyClockInCap: no reachable contact → NOT capped, admin alert raised", async (t) => {
  const admin = await storage.getUser("admin-dev-001");
  // No email and no phone → can't notify → must pay actual time.
  const [emp] = await db.insert(users).values({
    email: null, phone: null, firstName: "Early", lastName: `cap-${Date.now().toString(36)}`,
    role: "employee", companyId: admin?.companyId ?? null,
  }).returning();
  // Scheduled 9:00 every day.
  for (let dow = 0; dow <= 6; dow++) {
    await db.insert(employeeSchedules).values({ employeeId: emp.id, dayOfWeek: dow, startTime: "09:00", endTime: "17:00", isActive: true });
  }
  // A fingerprint clock-in at 07:00 UTC (use UTC tz so local == UTC in the test).
  const punchAt = new Date("2026-06-15T07:00:00Z");
  const [punch] = await db.insert(punchLogs).values({
    employeeId: emp.id, workDate: "2026-06-15", clockIn: punchAt, roundedClockIn: punchAt,
    clockOut: null, hoursWorked: null, status: "in-progress", source: "biometric",
  } as any).returning();

  t.after(async () => {
    await db.delete(systemAlerts).where(eq(systemAlerts.employeeId, emp.id)).catch(() => {});
    await db.delete(punchLogs).where(eq(punchLogs.employeeId, emp.id)).catch(() => {});
    await db.delete(employeeSchedules).where(eq(employeeSchedules.employeeId, emp.id)).catch(() => {});
    await db.delete(users).where(eq(users.id, emp.id)).catch(() => {});
  });

  const res = await applyEarlyClockInCap((await storage.getUser(emp.id))!, { punchLogId: punch.id, punchAt, timezone: "UTC" });
  assert.equal(res.capped, false, "cannot cap without notifying");
  assert.equal(res.earlyMinutes, 120, "detected 2h early");

  // roundedClockIn must be unchanged (pay the actual early time).
  const [after] = await db.select().from(punchLogs).where(eq(punchLogs.id, punch.id));
  assert.equal(new Date(after.roundedClockIn as Date).getTime(), punchAt.getTime(), "roundedClockIn unchanged (not capped)");

  // An actionable admin alert was raised.
  const alerts = await db.select().from(systemAlerts).where(eq(systemAlerts.employeeId, emp.id));
  assert.ok(alerts.some((a) => a.type === "early_clock_in_uncapped"), "raised early_clock_in_uncapped alert");
});
