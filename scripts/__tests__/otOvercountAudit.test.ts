/**
 * The OT over-count audit RECONSTRUCTS old (daily) vs new (weekly-only) overtime
 * from current worked-hours data + the employee's schedule — so it works even
 * after migration 0095 is live. These cases prove both directions:
 *   - no schedule  → old daily OT OVER-counts vs weekly-only
 *   - partial schedule → old holiday-exclusion UNDER-counts vs weekly-only
 *
 * Run: `npx tsx scripts/__tests__/otOvercountAudit.test.ts` (needs DATABASE_URL to
 * import the engine graph; the assertions themselves are pure).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_PAY_CALC_POLICY, type PayCalcPolicy } from "../../server/payrollEngine";
import { reconstructOvertime } from "../ot-overcount-audit";

// Base resolved policy (weekly threshold 40, Thu-start week) — the audit overlays
// the old/new OT knobs itself.
const POLICY: PayCalcPolicy = {
  ...DEFAULT_PAY_CALC_POLICY,
  otThresholdWeekly: 40,
  weeklyOvertimeEnabled: true,
  autoCalculateOT: true,
  overtimeEnabled: true,
  workweekStartDay: 4,
};

// Nov 19 2026 is Thu (the workweek start): Thu/Fri/Sun/Mon/Tue = one workweek, 45h.
const WEEK = [
  { date: "2026-11-19", totalHours: 7 },  // Thu
  { date: "2026-11-20", totalHours: 7 },  // Fri
  { date: "2026-11-22", totalHours: 9 },  // Sun
  { date: "2026-11-23", totalHours: 10 }, // Mon
  { date: "2026-11-24", totalHours: 12 }, // Tue
];

test("no schedule: old daily OT over-counts vs weekly-only", () => {
  const r = reconstructOvertime(WEEK, [], POLICY);
  assert.equal(r.totalHours, 45);
  // Old: daily OT on 9/10/12h days = 1+2+4 = 7h (week regular 38 < 40, no weekly add).
  assert.equal(r.oldOT, 7);
  // New: weekly-only = 45 - 40 = 5h.
  assert.equal(r.newOT, 5);
  assert.equal(r.delta, 2, "over-counted by 2h");
});

test("Monday-only schedule: old holiday-exclusion under-counts vs weekly-only", () => {
  // scheduledDays = [1] (Mon). Thu/Fri/Sun/Tue are non-scheduled → holidays →
  // excluded from daily OT AND from the weekly threshold under the old rule.
  const r = reconstructOvertime(WEEK, [1], POLICY);
  assert.equal(r.totalHours, 45);
  // Old: only Mon (10h, scheduled) books daily OT = 2h; the excluded days add none.
  assert.equal(r.oldOT, 2);
  // New: all 45h count → 5h weekly OT.
  assert.equal(r.newOT, 5);
  assert.equal(r.delta, -3, "under-counted by 3h");
});

test("no overtime either way → delta 0", () => {
  const short = [
    { date: "2026-11-19", totalHours: 6 },
    { date: "2026-11-20", totalHours: 7 },
    { date: "2026-11-23", totalHours: 8 },
  ]; // 21h, no day over 8, week under 40
  const r = reconstructOvertime(short, [], POLICY);
  assert.equal(r.oldOT, 0);
  assert.equal(r.newOT, 0);
  assert.equal(r.delta, 0);
});

test("per-day/attendance employees (null totalHours) are ignored", () => {
  const mixed = [
    { date: "2026-11-19", totalHours: null },
    { date: "2026-11-20", totalHours: 45 },
  ];
  const r = reconstructOvertime(mixed, [], POLICY);
  assert.equal(r.totalHours, 45);
  assert.equal(r.newOT, 5);
});
