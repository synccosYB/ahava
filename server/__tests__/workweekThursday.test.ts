/**
 * Workweek boundary → weekly overtime.
 *
 * Regression for the Ninotshka Perry-Grant bug: a stale stored attendance policy
 * carried workweekStartDay 0 (Sunday), so a Thu–Wed period split across two OT
 * weeks and under-counted weekly overtime (54h34m worked showed ~58m OT instead
 * of ~14h34m). The live resolver now forces workweekStartDay = 4 (Thursday). This
 * pins the engine behavior both ways so the regression can't come back silently.
 *
 * Pure logic, but importing payrollEngine pulls the db module (needs DATABASE_URL
 * at import), so run with any placeholder URL:
 *   DATABASE_URL=postgres://x@localhost/x npx tsx server/__tests__/workweekThursday.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeWeeklyHours, DEFAULT_PAY_CALC_POLICY, type PayCalcPolicy } from "../payrollEngine";

const round2 = (n: number) => Math.round(n * 100) / 100;

// Ninotshka's real week: Thu 11/26 .. Wed 12/02, all worked, total 54h34m.
// Her schedule is Mon–Thu, so Fri/Sun are non-scheduled ("holiday") days.
const DAYS = [
  { date: "2026-11-26", hours: round2(6 + 11 / 60), isHoliday: false }, // Thu  6h11m (scheduled)
  { date: "2026-11-27", hours: round2(7 + 26 / 60), isHoliday: true },  // Fri  7h26m (off)
  { date: "2026-11-29", hours: round2(9 + 11 / 60), isHoliday: true },  // Sun  9h11m (off)
  { date: "2026-11-30", hours: round2(10 + 18 / 60), isHoliday: false },// Mon 10h18m
  { date: "2026-12-01", hours: round2(10 + 33 / 60), isHoliday: false },// Tue 10h33m
  { date: "2026-12-02", hours: round2(10 + 56 / 60), isHoliday: false },// Wed 10h56m
];

function policy(overrides: Partial<PayCalcPolicy>): PayCalcPolicy {
  return {
    ...DEFAULT_PAY_CALC_POLICY,
    otThresholdDaily: null,          // weekly-only overtime (Ahava rule)
    weeklyOvertimeEnabled: true,
    otThresholdWeekly: 40,
    autoCalculateOT: true,
    overtimeEnabled: true,
    holidayOtExclusion: false,       // count all worked hours (the #127 rule)
    ...overrides,
  };
}

test("Thursday workweek (4): the whole Thu–Wed period is ONE week → ~14h34m OT", () => {
  const r = computeWeeklyHours(DAYS, policy({ workweekStartDay: 4 }));
  const total = round2(DAYS.reduce((s, d) => s + d.hours, 0));
  // All 54h34m fall in one Thursday-week → OT = total − 40.
  assert.equal(r.summary.overtimeHours, round2(total - 40));
  // Sanity: that's about 14h34m.
  assert.ok(r.summary.overtimeHours > 14 && r.summary.overtimeHours < 15, `expected ~14.5h, got ${r.summary.overtimeHours}`);
});

test("Sunday workweek (0): the bug — Thu/Fri fall in the prior week → only ~58m OT", () => {
  const r = computeWeeklyHours(DAYS, policy({ workweekStartDay: 0 }));
  // Sun+Mon+Tue+Wed = 40h58m in the Sunday-week → 58m OT; Thu+Fri sit in the
  // previous week under 40h with no OT. This is exactly the wrong number we saw.
  const sundayWeek = round2(DAYS[2].hours + DAYS[3].hours + DAYS[4].hours + DAYS[5].hours);
  assert.equal(r.summary.overtimeHours, round2(sundayWeek - 40));
  assert.ok(r.summary.overtimeHours < 1, `expected ~0.97h, got ${r.summary.overtimeHours}`);
});
