/**
 * Payroll ID code formatting (pure). No DB needed, but importing payrollReport
 * pulls the db module (needs DATABASE_URL at import), so run with a placeholder:
 *   DATABASE_URL=postgres://x@localhost/x npx tsx server/__tests__/payrollIdFormat.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatPayrollIdCode, payrollIdSegment } from "../services/payrollReport";

test("segment: uppercases, strips punctuation/diacritics, caps length", () => {
  assert.equal(payrollIdSegment("Sumner"), "SUMNER");
  assert.equal(payrollIdSegment("Sumner Ave."), "SUMNERAV"); // spaces/dots removed, capped at 8
  assert.equal(payrollIdSegment("B.C.M. Payroll"), "BCMPAYRO"); // "BCMPAYROLL" capped at 8
  assert.equal(payrollIdSegment("Café Lakewood"), "CAFELAKE"); // diacritic stripped, 8 chars
  assert.equal(payrollIdSegment(""), "");
  assert.equal(payrollIdSegment(null), "");
});

test("code: PR-year-seq4-LOCATION-COMPANY when split by location", () => {
  assert.equal(
    formatPayrollIdCode({ year: 2026, seq: 1, locationLabel: "Sumner", companyLabel: "BCM" }),
    "PR-2026-0001-SUMNER-BCM",
  );
});

test("code: omits location segment when not split (null location)", () => {
  assert.equal(
    formatPayrollIdCode({ year: 2026, seq: 42, locationLabel: null, companyLabel: "Ahava Medical" }),
    "PR-2026-0042-AHAVAMED",
  );
});

test("code: empty company falls back to NONE", () => {
  assert.equal(
    formatPayrollIdCode({ year: 2026, seq: 7, locationLabel: null, companyLabel: "" }),
    "PR-2026-0007-NONE",
  );
});

test("code: sequence pads to 4 but grows beyond", () => {
  assert.equal(
    formatPayrollIdCode({ year: 2027, seq: 12345, locationLabel: null, companyLabel: "Co" }),
    "PR-2027-12345-CO",
  );
});
