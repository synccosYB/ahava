import { test } from "node:test";
import assert from "node:assert/strict";
import {
  newAlertIds,
  overtimeToastText,
  seenAlertsKey,
  OVERTIME_WARNING_TYPE,
} from "../alertNotifications";

test("newAlertIds returns only ids not already seen, in order", () => {
  const seen = new Set(["a", "b"]);
  assert.deepEqual(newAlertIds(["a", "b", "c", "d"], seen), ["c", "d"]);
  assert.deepEqual(newAlertIds(["a", "b"], seen), []);
  assert.deepEqual(newAlertIds([], seen), []);
  // Nothing seen yet → everything is new.
  assert.deepEqual(newAlertIds(["x", "y"], new Set()), ["x", "y"]);
});

test("overtimeToastText: a single employee reads naturally", () => {
  const r = overtimeToastText(["Chaim Tester"]);
  assert.equal(r.title, "Overtime warning");
  assert.equal(r.description, "Chaim Tester is nearing weekly overtime.");
});

test("overtimeToastText: several employees roll into one line", () => {
  const r = overtimeToastText(["Chaim Tester", "Shaina Adleman"]);
  assert.match(r.description, /2 employees are nearing weekly overtime/);
  assert.match(r.description, /Chaim Tester, Shaina Adleman/);
});

test("overtimeToastText: dedupes and ignores blank names", () => {
  const r = overtimeToastText(["Ann", "Ann", "  ", "Bob"]);
  assert.match(r.description, /2 employees/);
  assert.match(r.description, /Ann, Bob/);
});

test("overtimeToastText: empty list falls back to a generic single message", () => {
  assert.equal(overtimeToastText([]).description, "An employee is nearing weekly overtime.");
});

test("seenAlertsKey is per-user and stable", () => {
  assert.equal(seenAlertsKey("u1"), "ahava.overtimeAlerts.seen.u1");
  assert.equal(seenAlertsKey(undefined), "ahava.overtimeAlerts.seen.anon");
});

test("OVERTIME_WARNING_TYPE matches the server alert type", () => {
  assert.equal(OVERTIME_WARNING_TYPE, "overtime_warning");
});
