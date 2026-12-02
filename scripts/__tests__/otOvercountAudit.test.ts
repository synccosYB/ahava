/**
 * The OT over-count audit's weekly-only recompute. Proves it (a) matches the
 * post-fix weekly rule and (b) comes out BELOW the old daily-overtime total for a
 * week of long days — i.e. it detects the over-count.
 *
 * Run: `npx tsx scripts/__tests__/otOvercountAudit.test.ts` (needs DATABASE_URL to
 * import the engine graph; the assertions themselves are pure).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PAY_CALC_POLICY, computeWeeklyHours, round2, type PayCalcPolicy } from "../../server/payrollEngine";
import { weeklyOnlyOvertimeFor } from "../ot-overcount-audit";

const WEEKLY_ONLY: PayCalcPolicy = {
  ...DEFAULT_PAY_CALC_POLICY,
  otThresholdDaily: null,
  otThresholdWeekly: 40,
  weeklyOvertimeEnabled: true,
  workweekStartDay: 4,
  holidayOtExclusion: false,
};
const DAILY_8: PayCalcPolicy = { ...WEEKLY_ONLY, otThresholdDaily: 8, holidayOtExclusion: true };

// Nov 19 2026 is Thu (the workweek start) → these five days are one workweek.
const WEEK = [
  { date: "2026-11-19", totalHours: 7 },
  { date: "2026-11-20", totalHours: 7 },
  { date: "2026-11-22", totalHours: 9 },
  { date: "2026-11-23", totalHours: 10 },
  { date: "2026-11-24", totalHours: 12 },
]; // 45h total

test("weekly-only OT = hours over 40, all days counted", () => {
  assert.equal(weeklyOnlyOvertimeFor(WEEK, WEEKLY_ONLY), 5);
});

test("a week under 40h has no weekly OT", () => {
  const short = [
    { date: "2026-11-19", totalHours: 9 },
    { date: "2026-11-20", totalHours: 9 },
    { date: "2026-11-23", totalHours: 10 },
  ]; // 28h
  assert.equal(weeklyOnlyOvertimeFor(short, WEEKLY_ONLY), 0);
});

test("detects over-count: old daily-8 OT exceeds the weekly-only OT", () => {
  // What the live (pre-fix) engine would book: daily OT on the 9/10/12h days.
  const days = WEEK.map((e) => ({ date: e.date, hours: e.totalHours, isHoliday: false }));
  const oldOT = round2(computeWeeklyHours(days, DAILY_8).summary.overtimeHours);
  const newOT = weeklyOnlyOvertimeFor(WEEK, WEEKLY_ONLY);
  assert.equal(oldOT, 7, "daily OT: (9-8)+(10-8)+(12-8) = 7h");
  assert.equal(newOT, 5, "weekly-only: 45-40 = 5h");
  assert.ok(oldOT > newOT, "over-counted by 2h");
});

test("per-day/attendance employees (null totalHours) are ignored", () => {
  const mixed = [
    { date: "2026-11-19", totalHours: null },
    { date: "2026-11-20", totalHours: 45 },
  ];
  assert.equal(weeklyOnlyOvertimeFor(mixed, WEEKLY_ONLY), 5);
});
