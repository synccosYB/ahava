/**
 * Payroll round-trip reimport.
 *
 * An admin downloads an editable CSV of an OPEN batch, edits it in Excel, and
 * uploads it back. The system matches each row to an employee by Clock # and
 * computes a per-account before→after diff for review BEFORE anything is written.
 *
 * Two modes:
 *   - summary : one row per employee with blank "Adjust Hours" / "Adjust $"
 *               columns. The admin enters a DELTA (e.g. +2 hours, -50 dollars);
 *               the new total is old + delta. Applied as one adjustment record.
 *   - detailed: one row per worked day with an editable "Hours" column. The admin
 *               OVERWRITES a day's hours; applied as a direct overwrite of that
 *               day's record.
 *
 * This module is pure (parse + format + diff). The DB writes live in routes.ts.
 */
import { round2 } from "../payrollEngine";
import type { PayrollReportEmployee } from "./payrollReport";

// --- CSV parse / number helpers ---------------------------------------------

/**
 * Minimal RFC-4180-ish CSV parser (handles quotes, escaped quotes, CRLF). The
 * delimiter defaults to comma but can be a semicolon for euro-locale Excel,
 * which saves CSVs with `;`. A leading UTF-8 BOM (which Excel prepends) is
 * stripped so the first header cell still matches.
 */
export function parseCsv(text: string, delimiter = ","): string[][] {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === delimiter) { row.push(field); field = ""; }
    else if (c === "\n") { row.push(field); rows.push(row); row = []; field = ""; }
    else if (c === "\r") { /* ignore */ }
    else field += c;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * Parse an uploaded CSV, auto-detecting a comma vs. semicolon delimiter from the
 * first non-empty line (euro-locale Excel uses `;`). Prefers whichever delimiter
 * yields more columns on that line.
 */
export function parseUploadedCsv(text: string): string[][] {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
  const commas = (firstLine.match(/,/g) ?? []).length;
  const semis = (firstLine.match(/;/g) ?? []).length;
  return parseCsv(text, semis > commas ? ";" : ",");
}

/** Parse a user-entered number: blank → 0, strips $ , spaces, allows +/-. */
export function parseNum(raw: string | undefined): number | null {
  if (raw == null) return 0;
  const s = String(raw).replace(/[$,\s]/g, "").trim();
  if (s === "") return 0;
  if (!/^[+-]?\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// --- Round-trip CSV formatters (the file the admin edits) --------------------

const money = (val: number): string => {
  const parts = val.toFixed(2).split(".");
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `"$${parts.join(".")}"`;
};
const esc = (val: string): string => `"${String(val).replace(/"/g, '""')}"`;
const hrs = (val: number): string => val.toFixed(2);

export const ROUNDTRIP_SUMMARY_HEADER = "Clock #,Employee Name,Current Hours,Current Amount,Adjust Hours,Adjust $";
export const ROUNDTRIP_DETAILED_HEADER = "Clock #,Employee Name,Date,Hours,Amount";

/** Editable per-employee file: fill "Adjust Hours"/"Adjust $" with a +/- delta. */
export function formatRoundtripSummaryCsv(employees: PayrollReportEmployee[]): string {
  let csv = `${ROUNDTRIP_SUMMARY_HEADER}\n`;
  for (const e of employees) {
    csv += `${esc(e.clockNumber)},${esc(e.employeeName)},${hrs(e.totalPaidHours)},${money(e.totalAmount)},,\n`;
  }
  return csv;
}

/** Editable per-day file: overwrite the "Hours" column for a day. */
export function formatRoundtripDetailedCsv(employees: PayrollReportEmployee[]): string {
  let csv = `${ROUNDTRIP_DETAILED_HEADER}\n`;
  for (const e of employees) {
    for (const d of e.days) {
      csv += `${esc(e.clockNumber)},${esc(e.employeeName)},${d.sortDate},${hrs(d.paidHours)},${money(d.amount)}\n`;
    }
  }
  return csv;
}

// --- Diff (before → after), no writes ----------------------------------------

export interface ReimportSummaryChange {
  clockNumber: string;
  employeeId: string | null;
  name: string;
  adjustHours: number;
  adjustAmount: number;
  oldHours: number;
  oldAmount: number;
  newHours: number;
  newAmount: number;
  status: "changed" | "unchanged" | "unknown" | "error";
  note?: string;
}

export interface ReimportDetailedChange {
  clockNumber: string;
  employeeId: string | null;
  name: string;
  date: string;
  oldHours: number;
  newHours: number;
  oldAmount: number;
  newAmount: number;
  status: "changed" | "unchanged" | "unknown" | "error";
  note?: string;
}

/** Map a header row to column indices by (normalized) name, order-independent. */
function headerIndex(rows: string[][]): { idx: Record<string, number>; dataStart: number } | null {
  for (let i = 0; i < rows.length; i++) {
    const cells = rows[i].map((c) => c.trim().toLowerCase());
    if (cells.includes("clock #")) {
      const idx: Record<string, number> = {};
      cells.forEach((c, j) => { idx[c] = j; });
      return { idx, dataStart: i + 1 };
    }
  }
  return null;
}

/** Normalize an employee name for matching: trimmed, lower-case, collapsed spaces. */
function normalizeName(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Index employees by normalized name for fallback matching when a row has no
 * Clock # (an employee without an employee number exports with a blank Clock #).
 * A name shared by more than one employee maps to the sentinel "AMBIGUOUS" so we
 * never guess — those rows are reported as needing a Clock # instead.
 */
function buildNameIndex(employees: PayrollReportEmployee[]): Map<string, PayrollReportEmployee | "AMBIGUOUS"> {
  const idx = new Map<string, PayrollReportEmployee | "AMBIGUOUS">();
  for (const e of employees) {
    const key = normalizeName(e.employeeName || "");
    if (!key) continue;
    idx.set(key, idx.has(key) ? "AMBIGUOUS" : e);
  }
  return idx;
}

export function diffSummary(
  csvRows: string[][],
  employees: PayrollReportEmployee[],
): { changes: ReimportSummaryChange[]; headerOk: boolean } {
  const h = headerIndex(csvRows);
  if (!h || h.idx["adjust hours"] === undefined || h.idx["adjust $"] === undefined) {
    return { changes: [], headerOk: false };
  }
  // Whether the file carries the "Current Hours"/"Current Amount" columns, so we
  // can also honor a direct overwrite of the total (not just the Adjust delta).
  const curHoursCol = h.idx["current hours"];
  const curAmountCol = h.idx["current amount"];
  const byClock = new Map(employees.filter((e) => e.clockNumber).map((e) => [e.clockNumber.trim(), e]));
  const nameIndex = buildNameIndex(employees);
  const nameCol = h.idx["employee name"];
  const changes: ReimportSummaryChange[] = [];
  for (let i = h.dataStart; i < csvRows.length; i++) {
    const r = csvRows[i];
    const clockNumber = (r[h.idx["clock #"]] ?? "").trim();
    const nameCell = (nameCol !== undefined ? (r[nameCol] ?? "") : "").trim();
    if (!clockNumber && !nameCell) continue; // truly blank line
    const adjH = parseNum(r[h.idx["adjust hours"]]);
    const adjA = parseNum(r[h.idx["adjust $"]]);

    // Resolve the employee: Clock # wins; when it's blank or unmatched, fall back
    // to a UNIQUE employee-name match (employees without a Clock # export blank).
    let emp = clockNumber ? byClock.get(clockNumber) : undefined;
    let ambiguousName = false;
    if (!emp && nameCell) {
      const byName = nameIndex.get(normalizeName(nameCell));
      if (byName === "AMBIGUOUS") ambiguousName = true;
      else if (byName) emp = byName;
    }
    const matchedByName = !!emp && !clockNumber;
    const name = emp?.employeeName ?? nameCell;
    const dispClock = clockNumber || emp?.clockNumber || "";

    if (adjH === null || adjA === null) {
      changes.push({ clockNumber: dispClock, employeeId: emp?.employeeId ?? null, name, adjustHours: 0, adjustAmount: 0, oldHours: emp?.totalPaidHours ?? 0, oldAmount: emp?.totalAmount ?? 0, newHours: 0, newAmount: 0, status: "error", note: "Adjust columns must be numbers (e.g. +2 or -50)." });
      continue;
    }
    if (!emp) {
      const note = ambiguousName
        ? `More than one employee named "${nameCell}" — add their Clock # to the row.`
        : clockNumber
          ? "No employee in this batch with that Clock #."
          : `No employee named "${nameCell}" in this batch.`;
      changes.push({ clockNumber: dispClock, employeeId: null, name, adjustHours: adjH, adjustAmount: adjA, oldHours: 0, oldAmount: 0, newHours: 0, newAmount: 0, status: "unknown", note });
      continue;
    }

    // Resolve the effective hours/$ delta. An explicit Adjust entry wins. When
    // the Adjust columns are both blank, fall back to treating a changed
    // "Current Hours"/"Current Amount" total as an OVERWRITE and derive the
    // implied delta — so editing the total column (the natural mistake) still
    // takes effect. The derived delta lands the new total exactly on what the
    // admin typed.
    let effAdjH = adjH;
    let effAdjA = adjA;
    let viaOverwrite = false;
    if (adjH === 0 && adjA === 0) {
      const typedHours = curHoursCol !== undefined ? parseNum(r[curHoursCol]) : null;
      const typedAmount = curAmountCol !== undefined ? parseNum(r[curAmountCol]) : null;
      const hoursEdited = typedHours !== null && typedHours >= 0 && round2(typedHours) !== round2(emp.totalPaidHours);
      const amountEdited = typedAmount !== null && round2(typedAmount) !== round2(emp.totalAmount);
      if (hoursEdited || amountEdited) {
        viaOverwrite = true;
        const targetHours = hoursEdited ? (typedHours as number) : emp.totalPaidHours;
        effAdjH = round2(targetHours - emp.totalPaidHours);
        // Amount implied purely by the hours change (at the employee's rate).
        const amountFromHours = round2(emp.totalAmount + effAdjH * emp.payRate);
        // If they also overwrote the Amount total, make up the difference as a
        // flat $ delta so the new total equals exactly what they typed.
        effAdjA = amountEdited ? round2((typedAmount as number) - amountFromHours) : 0;
      }
    }

    if (effAdjH === 0 && effAdjA === 0) {
      changes.push({ clockNumber: dispClock, employeeId: emp.employeeId, name, adjustHours: 0, adjustAmount: 0, oldHours: emp.totalPaidHours, oldAmount: emp.totalAmount, newHours: emp.totalPaidHours, newAmount: emp.totalAmount, status: "unchanged" });
      continue;
    }
    const newHours = round2(emp.totalPaidHours + effAdjH);
    const newAmount = round2(emp.totalAmount + effAdjH * emp.payRate + effAdjA);
    const noteParts = [
      viaOverwrite ? "From the edited total (Current column)." : null,
      matchedByName ? "Matched by name (no Clock #)." : null,
    ].filter(Boolean);
    changes.push({
      clockNumber: dispClock, employeeId: emp.employeeId, name,
      adjustHours: round2(effAdjH), adjustAmount: round2(effAdjA),
      oldHours: round2(emp.totalPaidHours), oldAmount: round2(emp.totalAmount),
      newHours, newAmount, status: "changed",
      note: noteParts.length ? noteParts.join(" ") : undefined,
    });
  }
  return { changes, headerOk: true };
}

export function diffDetailed(
  csvRows: string[][],
  employees: PayrollReportEmployee[],
): { changes: ReimportDetailedChange[]; headerOk: boolean } {
  const h = headerIndex(csvRows);
  if (!h || h.idx["date"] === undefined || h.idx["hours"] === undefined) {
    return { changes: [], headerOk: false };
  }
  // Index the employee by clock AND by (unique) name, and their report days by
  // employeeId+date — so an employee with no Clock # still matches by name.
  const dayByKey = new Map<string, { emp: PayrollReportEmployee; oldHours: number; oldAmount: number }>();
  const empByClock = new Map<string, PayrollReportEmployee>();
  const nameIndex = buildNameIndex(employees);
  for (const e of employees) {
    if (e.clockNumber) empByClock.set(e.clockNumber.trim(), e);
    for (const d of e.days) dayByKey.set(`${e.employeeId}__${d.sortDate}`, { emp: e, oldHours: d.paidHours, oldAmount: d.amount });
  }
  const nameCol = h.idx["employee name"];
  const changes: ReimportDetailedChange[] = [];
  for (let i = h.dataStart; i < csvRows.length; i++) {
    const r = csvRows[i];
    const clockNumber = (r[h.idx["clock #"]] ?? "").trim();
    const nameCell = (nameCol !== undefined ? (r[nameCol] ?? "") : "").trim();
    const date = (r[h.idx["date"]] ?? "").trim();
    if ((!clockNumber && !nameCell) || !date) continue;
    const newHours = parseNum(r[h.idx["hours"]]);

    // Resolve the employee: Clock # wins, else a unique name match.
    let emp = clockNumber ? empByClock.get(clockNumber) : undefined;
    let ambiguousName = false;
    if (!emp && nameCell) {
      const byName = nameIndex.get(normalizeName(nameCell));
      if (byName === "AMBIGUOUS") ambiguousName = true;
      else if (byName) emp = byName;
    }
    const matchedByName = !!emp && !clockNumber;
    const name = emp?.employeeName ?? nameCell;
    const dispClock = clockNumber || emp?.clockNumber || "";

    if (newHours === null || newHours < 0) {
      changes.push({ clockNumber: dispClock, employeeId: emp?.employeeId ?? null, name, date, oldHours: 0, newHours: 0, oldAmount: 0, newAmount: 0, status: "error", note: "Hours must be a non-negative number." });
      continue;
    }
    const day = emp ? dayByKey.get(`${emp.employeeId}__${date}`) : undefined;
    if (!emp || !day) {
      const note = ambiguousName
        ? `More than one employee named "${nameCell}" — add their Clock # to the row.`
        : emp
          ? "No day in this batch for that employee + date."
          : clockNumber
            ? "No employee in this batch with that Clock #."
            : `No employee named "${nameCell}" in this batch.`;
      changes.push({ clockNumber: dispClock, employeeId: emp?.employeeId ?? null, name, date, oldHours: 0, newHours, oldAmount: 0, newAmount: 0, status: "unknown", note });
      continue;
    }
    if (round2(newHours) === round2(day.oldHours)) {
      changes.push({ clockNumber: dispClock, employeeId: emp.employeeId, name, date, oldHours: round2(day.oldHours), newHours: round2(newHours), oldAmount: round2(day.oldAmount), newAmount: round2(day.oldAmount), status: "unchanged" });
      continue;
    }
    // Overwrite: the day becomes `newHours` regular at the employee's rate.
    const newAmount = round2(newHours * emp.payRate);
    changes.push({ clockNumber: dispClock, employeeId: emp.employeeId, name, date, oldHours: round2(day.oldHours), newHours: round2(newHours), oldAmount: round2(day.oldAmount), newAmount, status: "changed", note: matchedByName ? "Matched by name (no Clock #)." : undefined });
  }
  return { changes, headerOk: true };
}
