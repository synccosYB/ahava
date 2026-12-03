/**
 * Split pay (Yenty Klein case): the first N hours per workweek stay on the
 * employee's own (W-2) check; everything above the cap that week overflows to a
 * separate payee. Both buckets are regular straight-time hours — no overtime.
 *
 * Pure logic — no DB is touched, but importing payrollEngine pulls the db module
 * which requires DATABASE_URL at import time, so run with any placeholder URL:
 *   DATABASE_URL=postgres://x@localhost/x npx tsx server/__tests__/splitPay.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { computeSplitPay } from "../payrollEngine";

const round2 = (n: number) => Math.round(n * 100) / 100;

// Workweek start days: 1 = Monday, 4 = Thursday (Ahava's actual start).

test("single Monday-week: cap fills from the earliest hours, rest overflows", () => {
  // Mon–Fri 10h each = 50h, cap 16. Week starts Monday.
  const days = [
    { date: "2026-11-30", hours: 10 }, // Mon
    { date: "2026-12-01", hours: 10 }, // Tue
    { date: "2026-12-02", hours: 10 }, // Wed
    { date: "2026-12-03", hours: 10 }, // Thu
    { date: "2026-12-04", hours: 10 }, // Fri
  ];
  const r = computeSplitPay(days, 16, 1);
  assert.equal(r.totalW2Hours, 16);
  assert.equal(r.totalOverflowHours, 34);
  // Mon full to W-2, Tue straddles (6 W-2 / 4 overflow), rest all overflow.
  assert.deepEqual(r.days[0], { date: "2026-11-30", w2Hours: 10, overflowHours: 0 });
  assert.deepEqual(r.days[1], { date: "2026-12-01", w2Hours: 6, overflowHours: 4 });
  assert.deepEqual(r.days[2], { date: "2026-12-02", w2Hours: 0, overflowHours: 10 });
});

test("under the cap: everything stays on the W-2 check", () => {
  const r = computeSplitPay([{ date: "2026-11-30", hours: 5 }], 16, 1);
  assert.equal(r.totalW2Hours, 5);
  assert.equal(r.totalOverflowHours, 0);
});

test("Yenty's real week (Thursday workweek): W-2 capped at 16, rest overflows", () => {
  // Thu 11/26 .. Wed 12/02, a single Thursday-start workweek. Minutes → decimals.
  const days = [
    { date: "2026-11-26", hours: round2(6 + 11 / 60) },  // Thu 6h11m
    { date: "2026-11-27", hours: round2(7 + 26 / 60) },  // Fri 7h26m
    { date: "2026-11-29", hours: round2(9 + 11 / 60) },  // Sun 9h11m
    { date: "2026-11-30", hours: round2(10 + 18 / 60) }, // Mon 10h18m
    { date: "2026-12-01", hours: round2(10 + 33 / 60) }, // Tue 10h33m
    { date: "2026-12-02", hours: round2(10 + 56 / 60) }, // Wed 10h56m
  ];
  const total = round2(days.reduce((s, d) => s + d.hours, 0));
  const r = computeSplitPay(days, 16, 4);
  assert.equal(r.totalW2Hours, 16, "W-2 is capped at exactly 16");
  assert.equal(r.totalOverflowHours, round2(total - 16), "overflow is everything above 16");
  // Cap fills Thu(6.18) + Fri(7.43) fully, then straddles Sunday.
  assert.deepEqual(r.days[0], { date: "2026-11-26", w2Hours: round2(6 + 11 / 60), overflowHours: 0 });
  // Daily hours are rounded to 2dp first (as the batch build does), so the cap
  // remainder on Sunday is 16 − 6.18 − 7.43 = 2.39.
  assert.equal(r.days.find(d => d.date === "2026-11-29")!.w2Hours, round2(16 - round2(6 + 11 / 60) - round2(7 + 26 / 60)));
});

test("cap applies PER workweek (two Thursday-weeks each get their own 16)", () => {
  const days = [
    // Week A (Thu 11/26 start): 20h → 16 W-2 / 4 overflow
    { date: "2026-11-26", hours: 20 },
    // Week B (Thu 12/03 start): 20h → 16 W-2 / 4 overflow
    { date: "2026-12-03", hours: 20 },
  ];
  const r = computeSplitPay(days, 16, 4);
  assert.equal(r.totalW2Hours, 32, "two weeks × 16 cap");
  assert.equal(r.totalOverflowHours, 8);
  assert.deepEqual(r.days[0], { date: "2026-11-26", w2Hours: 16, overflowHours: 4 });
  assert.deepEqual(r.days[1], { date: "2026-12-03", w2Hours: 16, overflowHours: 4 });
});

test("cap of 0 sends everything to overflow; empty input is empty", () => {
  const r0 = computeSplitPay([{ date: "2026-11-30", hours: 8 }], 0, 1);
  assert.equal(r0.totalW2Hours, 0);
  assert.equal(r0.totalOverflowHours, 8);
  const empty = computeSplitPay([], 16, 1);
  assert.deepEqual(empty, { days: [], totalW2Hours: 0, totalOverflowHours: 0 });
});

test("zero-hour days are ignored", () => {
  const days = [
    { date: "2026-11-30", hours: 0 },
    { date: "2026-12-01", hours: 18 },
  ];
  const r = computeSplitPay(days, 16, 1);
  assert.equal(r.days.length, 1);
  assert.deepEqual(r.days[0], { date: "2026-12-01", w2Hours: 16, overflowHours: 2 });
});
