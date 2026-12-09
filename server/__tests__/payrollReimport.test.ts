/**
 * Payroll round-trip reimport: CSV parse, number parse, and the before→after diff
 * for summary (+/- deltas) and detailed (day overwrite). Pure logic.
 *
 * Importing payrollReimport pulls payrollEngine → db (needs DATABASE_URL at
 * import), so run with a placeholder URL:
 *   DATABASE_URL=postgres://x@localhost/x npx tsx server/__tests__/payrollReimport.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseCsv, parseUploadedCsv, parseNum,
  formatRoundtripSummaryCsv, formatRoundtripDetailedCsv,
  diffSummary, diffDetailed,
} from "../services/payrollReimport";
import type { PayrollReportEmployee, PayrollReportDay } from "../services/payrollReport";

function day(over: Partial<PayrollReportDay>): PayrollReportDay {
  return {
    employeeName: "P", clockNumber: "100", taxClassification: "W-2", payrollCompany: "", payrollCompanyId: null, payee: "", payeeMemo: "",
    amount: 0, payType: "Regular", department: "", location: "", payrollProcessor: "",
    paidHours: 0, payRate: 20, dateWorked: "", sortDate: "2026-11-02", wasCorrected: false, bonusAmount: 0, bonusDescriptions: [],
    ...over,
  };
}
function emp(over: Partial<PayrollReportEmployee>): PayrollReportEmployee {
  return {
    employeeId: "u1", employeeName: "Test Person", clockNumber: "100", taxClassification: "W-2",
    payrollCompany: "Acme", payrollCompanyId: null, payee: "", payeeMemo: "", department: "", location: "", payrollProcessor: "",
    payType: "Regular", payRate: 20, days: [], totalAmount: 800, totalPaidHours: 40, totalBonusAmount: 0,
    ...over,
  };
}

test("parseCsv handles quotes, embedded commas, and CRLF", () => {
  const rows = parseCsv('a,b,c\r\n"x,y","he said ""hi""",3\r\n');
  assert.deepEqual(rows[0], ["a", "b", "c"]);
  assert.deepEqual(rows[1], ["x,y", 'he said "hi"', "3"]);
});

test("parseNum: blank→0, signs, currency, junk→null", () => {
  assert.equal(parseNum(""), 0);
  assert.equal(parseNum(undefined), 0);
  assert.equal(parseNum("+2"), 2);
  assert.equal(parseNum("-50"), -50);
  assert.equal(parseNum("$1,234.50"), 1234.5);
  assert.equal(parseNum("8"), 8);
  assert.equal(parseNum("abc"), null);
});

test("diffSummary: +2h on a $20/h employee → new total hours & amount", () => {
  const employees = [emp({ clockNumber: "100", payRate: 20, totalPaidHours: 40, totalAmount: 800 })];
  const csv = `${formatRoundtripSummaryCsv(employees).trim()}\n`.replace(/,,\n/, ",2,\n"); // set Adjust Hours=2
  const { changes, headerOk } = diffSummary(parseCsv(csv), employees);
  assert.ok(headerOk);
  const c = changes[0];
  assert.equal(c.status, "changed");
  assert.equal(c.adjustHours, 2);
  assert.equal(c.newHours, 42);
  assert.equal(c.newAmount, 840); // 800 + 2*20
});

test("diffSummary: flat $ delta, unknown clock, and unchanged row", () => {
  const employees = [emp({ clockNumber: "100", totalAmount: 800 })];
  const rows = parseCsv(
    "Clock #,Employee Name,Current Hours,Current Amount,Adjust Hours,Adjust $\n" +
    "100,Test Person,40,\"$800.00\",0,-50\n" +   // -$50 → changed
    "999,Ghost,0,\"$0.00\",0,0\n" +               // unknown clock
    "100b,Nobody,0,0,0,0\n",                        // unchanged + unknown (no match) — treated unknown
  );
  const { changes } = diffSummary(rows, employees);
  const byClock = Object.fromEntries(changes.map((c) => [c.clockNumber, c]));
  assert.equal(byClock["100"].status, "changed");
  assert.equal(byClock["100"].newAmount, 750);
  assert.equal(byClock["999"].status, "unknown");
});

test("diffSummary: edited CURRENT HOURS total (blank Adjust) → overwrite delta", () => {
  // The common mistake: admin changes "Current Hours" 40→42 and leaves Adjust blank.
  const employees = [emp({ clockNumber: "100", payRate: 20, totalPaidHours: 40, totalAmount: 800 })];
  const rows = parseCsv(
    "Clock #,Employee Name,Current Hours,Current Amount,Adjust Hours,Adjust $\n" +
    "100,Test Person,42,\"$800.00\",,\n",
  );
  const { changes } = diffSummary(rows, employees);
  assert.equal(changes[0].status, "changed");
  assert.equal(changes[0].adjustHours, 2);   // derived delta 42 - 40
  assert.equal(changes[0].newHours, 42);
  assert.equal(changes[0].newAmount, 840);    // 800 + 2*20
  assert.match(changes[0].note ?? "", /Current column/);
});

test("diffSummary: edited CURRENT AMOUNT total (blank Adjust) → flat $ overwrite", () => {
  const employees = [emp({ clockNumber: "100", payRate: 20, totalPaidHours: 40, totalAmount: 800 })];
  const rows = parseCsv(
    "Clock #,Employee Name,Current Hours,Current Amount,Adjust Hours,Adjust $\n" +
    "100,Test Person,40,\"$950.00\",,\n",
  );
  const { changes } = diffSummary(rows, employees);
  assert.equal(changes[0].status, "changed");
  assert.equal(changes[0].adjustHours, 0);
  assert.equal(changes[0].adjustAmount, 150); // 950 - 800
  assert.equal(changes[0].newAmount, 950);    // lands exactly on the typed total
});

test("diffSummary: Adjust columns WIN over an edited Current total", () => {
  const employees = [emp({ clockNumber: "100", payRate: 20, totalPaidHours: 40, totalAmount: 800 })];
  const rows = parseCsv(
    "Clock #,Employee Name,Current Hours,Current Amount,Adjust Hours,Adjust $\n" +
    "100,Test Person,999,\"$999.00\",3,\n", // explicit +3h must win
  );
  const { changes } = diffSummary(rows, employees);
  assert.equal(changes[0].adjustHours, 3);
  assert.equal(changes[0].newHours, 43);
});

test("diffSummary: unchanged Current total stays unchanged", () => {
  const employees = [emp({ clockNumber: "100", payRate: 20, totalPaidHours: 40, totalAmount: 800 })];
  const rows = parseCsv(
    "Clock #,Employee Name,Current Hours,Current Amount,Adjust Hours,Adjust $\n" +
    "100,Test Person,40,\"$800.00\",,\n",
  );
  const { changes } = diffSummary(rows, employees);
  assert.equal(changes[0].status, "unchanged");
});

test("diffSummary: blank Clock # falls back to a unique NAME match (Chaim Tester case)", () => {
  const employees = [emp({ employeeId: "u9", clockNumber: "", employeeName: "Chaim Tester", payRate: 30, totalPaidHours: 23.25, totalAmount: 666.75 })];
  const rows = parseCsv(
    "Clock #,Employee Name,Current Hours,Current Amount,Adjust Hours,Adjust $\n" +
    ",Chaim Tester,23.25,\"$666.75\",,+200\n", // blank clock, +$200 flat
  );
  const { changes } = diffSummary(rows, employees);
  assert.equal(changes[0].status, "changed");
  assert.equal(changes[0].employeeId, "u9");
  assert.equal(changes[0].adjustAmount, 200);
  assert.equal(changes[0].newAmount, 866.75);
  assert.match(changes[0].note ?? "", /Matched by name/);
});

test("diffSummary: blank Clock # with a DUPLICATE name → unknown, not a wrong match", () => {
  const employees = [
    emp({ employeeId: "a", clockNumber: "", employeeName: "Dup Name" }),
    emp({ employeeId: "b", clockNumber: "200", employeeName: "Dup Name" }),
  ];
  const rows = parseCsv(
    "Clock #,Employee Name,Current Hours,Current Amount,Adjust Hours,Adjust $\n" +
    ",Dup Name,40,\"$800.00\",2,\n",
  );
  const { changes } = diffSummary(rows, employees);
  assert.equal(changes[0].status, "unknown");
  assert.match(changes[0].note ?? "", /More than one employee/);
});

test("diffSummary: blank Clock # with a name not in the batch → unknown", () => {
  const employees = [emp({ clockNumber: "100", employeeName: "Real Person" })];
  const rows = parseCsv(
    "Clock #,Employee Name,Current Hours,Current Amount,Adjust Hours,Adjust $\n" +
    ",Ghost Person,40,\"$800.00\",2,\n",
  );
  const { changes } = diffSummary(rows, employees);
  assert.equal(changes[0].status, "unknown");
  assert.match(changes[0].note ?? "", /No employee named/);
});

test("diffDetailed: blank Clock # falls back to a unique NAME match", () => {
  const employees = [emp({ employeeId: "u9", clockNumber: "", employeeName: "Chaim Tester", payRate: 30, days: [day({ sortDate: "2026-11-30", paidHours: 8, amount: 240 })] })];
  const rows = parseCsv("Clock #,Employee Name,Date,Hours,Amount\n,Chaim Tester,2026-11-30,10,\"$240.00\"\n");
  const { changes } = diffDetailed(rows, employees);
  assert.equal(changes[0].status, "changed");
  assert.equal(changes[0].employeeId, "u9");
  assert.equal(changes[0].newHours, 10);
  assert.equal(changes[0].newAmount, 300);
});

test("parseUploadedCsv: strips BOM and auto-detects semicolon delimiter", () => {
  const employees = [emp({ clockNumber: "100", payRate: 20, totalPaidHours: 40, totalAmount: 800 })];
  // Euro-locale Excel: BOM + semicolons + edited total.
  const semi = "﻿Clock #;Employee Name;Current Hours;Current Amount;Adjust Hours;Adjust $\n" +
    "100;Test Person;42;\"$800.00\";;\n";
  const rows = parseUploadedCsv(semi);
  const { headerOk, changes } = diffSummary(rows, employees);
  assert.ok(headerOk, "semicolon header should be recognized");
  assert.equal(changes[0].status, "changed");
  assert.equal(changes[0].newHours, 42);
});

test("diffSummary: non-numeric adjust → error row", () => {
  const employees = [emp({ clockNumber: "100" })];
  const rows = parseCsv("Clock #,Employee Name,Current Hours,Current Amount,Adjust Hours,Adjust $\n100,Test,40,800,abc,0\n");
  const { changes } = diffSummary(rows, employees);
  assert.equal(changes[0].status, "error");
});

test("diffDetailed: overwrite a day's hours → new amount at rate", () => {
  const employees = [emp({ clockNumber: "100", payRate: 20, days: [day({ sortDate: "2026-11-02", paidHours: 8, amount: 160 })] })];
  const rows = parseCsv("Clock #,Employee Name,Date,Hours,Amount\n100,Test Person,2026-11-02,10,\"$160.00\"\n");
  const { changes, headerOk } = diffDetailed(rows, employees);
  assert.ok(headerOk);
  assert.equal(changes[0].status, "changed");
  assert.equal(changes[0].oldHours, 8);
  assert.equal(changes[0].newHours, 10);
  assert.equal(changes[0].newAmount, 200); // 10 * 20
});

test("diffDetailed: unchanged day and unknown date", () => {
  const employees = [emp({ clockNumber: "100", days: [day({ sortDate: "2026-11-02", paidHours: 8, amount: 160 })] })];
  const rows = parseCsv(
    "Clock #,Employee Name,Date,Hours,Amount\n" +
    "100,Test,2026-11-02,8,160\n" +    // unchanged
    "100,Test,2026-11-09,5,0\n",        // date not in batch → unknown
  );
  const { changes } = diffDetailed(rows, employees);
  const byDate = Object.fromEntries(changes.map((c) => [c.date, c]));
  assert.equal(byDate["2026-11-02"].status, "unchanged");
  assert.equal(byDate["2026-11-09"].status, "unknown");
});

test("formatters round-trip through the parser with the right headers", () => {
  const s = parseCsv(formatRoundtripSummaryCsv([emp({})]));
  assert.ok(s[0].map((c) => c.toLowerCase()).includes("adjust hours"));
  const d = parseCsv(formatRoundtripDetailedCsv([emp({ days: [day({})] })]));
  assert.ok(d[0].map((c) => c.toLowerCase()).includes("date"));
});
