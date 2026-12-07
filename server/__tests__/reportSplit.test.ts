/**
 * Custom report splits: grouping report employees by location / tax class /
 * payroll company / processor (combinable), and the CSV formatters.
 *
 * Pure logic, but importing payrollReport pulls the db module (needs DATABASE_URL
 * at import), so run with any placeholder URL:
 *   DATABASE_URL=postgres://x@localhost/x npx tsx server/__tests__/reportSplit.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { splitReportEmployees, formatSummaryCsv, formatDetailedCsv, type PayrollReportEmployee } from "../services/payrollReport";

function emp(over: Partial<PayrollReportEmployee>): PayrollReportEmployee {
  return {
    employeeId: over.employeeId ?? "u1",
    employeeName: over.employeeName ?? "Test Person",
    taxClassification: over.taxClassification ?? "W-2",
    payrollCompany: over.payrollCompany ?? "Acme",
    payrollCompanyId: over.payrollCompanyId ?? null,
    payee: "",
    payeeMemo: "",
    department: "",
    location: over.location ?? "Brooklyn",
    payrollProcessor: over.payrollProcessor ?? "EZ Payroll",
    payType: "Regular",
    payRate: 20,
    days: over.days ?? [],
    totalAmount: over.totalAmount ?? 100,
    totalPaidHours: over.totalPaidHours ?? 5,
    totalBonusAmount: 0,
    ...over,
  };
}

const EMPLOYEES = [
  emp({ employeeId: "a", location: "Brooklyn", taxClassification: "W-2", payrollCompany: "Acme" }),
  emp({ employeeId: "b", location: "Brooklyn", taxClassification: "1099", payrollCompany: "Acme" }),
  emp({ employeeId: "c", location: "Lakewood", taxClassification: "W-2", payrollCompany: "Beta" }),
];

test("no split → one 'All' group with everyone", () => {
  const groups = splitReportEmployees(EMPLOYEES, []);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].employees.length, 3);
});

test("split by location → one group per location", () => {
  const groups = splitReportEmployees(EMPLOYEES, ["location"]);
  assert.equal(groups.length, 2);
  const bk = groups.find((g) => g.label === "Brooklyn")!;
  assert.equal(bk.employees.length, 2);
  assert.equal(groups.find((g) => g.label === "Lakewood")!.employees.length, 1);
});

test("split by tax classification → W-2 vs 1099", () => {
  const groups = splitReportEmployees(EMPLOYEES, ["taxClass"]);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.map((g) => g.label).sort(), ["1099", "W-2"]);
});

test("combined split (company + location) → one group per combination", () => {
  const groups = splitReportEmployees(EMPLOYEES, ["payrollCompany", "location"]);
  // Acme·Brooklyn (a,b) and Beta·Lakewood (c)
  assert.equal(groups.length, 2);
  const acme = groups.find((g) => g.key === "Acme · Brooklyn")!;
  assert.equal(acme.employees.length, 2);
});

test("missing values fall into a labeled bucket, not dropped", () => {
  const groups = splitReportEmployees([emp({ employeeId: "z", location: "" })], ["location"]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, "No location");
});

test("formatters emit a title + header and a row per employee", () => {
  const summary = formatSummaryCsv([EMPLOYEES[0]], "Nov 1 - Nov 7", "Brooklyn");
  assert.ok(summary.startsWith("Brooklyn\n"));
  assert.ok(summary.includes("Employee Name,Tax Classification"));
  assert.ok(summary.includes("Test Person"));

  const detailed = formatDetailedCsv(
    [emp({ days: [{ employeeName: "Test Person", taxClassification: "W-2", payrollCompany: "Acme", payrollCompanyId: null, payee: "", payeeMemo: "", amount: 100, payType: "Regular", department: "", location: "Brooklyn", payrollProcessor: "EZ Payroll", paidHours: 5, payRate: 20, dateWorked: "Mon, 11/02/2026", sortDate: "2026-11-02", wasCorrected: false, bonusAmount: 0, bonusDescriptions: [] }] })],
    "Nov 1 - Nov 7",
  );
  assert.ok(detailed.includes("Date Worked"));
  assert.ok(detailed.includes("Paid Totals"));
});
