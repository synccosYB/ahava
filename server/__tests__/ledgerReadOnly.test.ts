/**
 * getLedgerForEmployee({ persist: false }) computes the ledger WITHOUT the
 * diff-upsert write-through — the read-only path the overtime over-count audit
 * relies on. The default (persist on) still writes. This guards against the
 * audit silently mutating production.
 *
 * Run: `npx tsx server/__tests__/ledgerReadOnly.test.ts` (needs DATABASE_URL + seed).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db } from "../db";
import { storage } from "../storage";
import { users, punchLogs, attendanceLedger } from "@shared/schema";
import { getLedgerForEmployee } from "../attendanceLedger";

const START = "2025-03-03"; // Monday
const END = "2025-03-09";
const NOW = new Date("2025-03-10T12:00:00Z");
const stamp = `roaudit-${Date.now().toString(36)}`;

test("getLedgerForEmployee persist:false writes nothing; default persists", async (t) => {
  const admin = await storage.getUser("admin-dev-001");
  const [emp] = await db.insert(users).values({
    email: `${stamp}@example.invalid`, firstName: "ReadOnly", lastName: stamp,
    role: "employee", companyId: admin?.companyId ?? null,
  }).returning();
  t.after(async () => {
    await db.delete(attendanceLedger).where(eq(attendanceLedger.employeeId, emp.id)).catch(() => {});
    await db.delete(punchLogs).where(eq(punchLogs.employeeId, emp.id)).catch(() => {});
    await db.delete(users).where(eq(users.id, emp.id)).catch(() => {});
  });

  // A simple 8h worked day — enough to produce one ledger row.
  await storage.createPunchLog({
    employeeId: emp.id, workDate: "2025-03-04",
    clockIn: new Date("2025-03-04T09:00:00Z"), clockOut: new Date("2025-03-04T17:00:00Z"),
    hoursWorked: 8, status: "completed", source: "manager", approved: true,
  });

  const empUser = (await storage.getUser(emp.id))!;
  const ledgerRows = () => db.select().from(attendanceLedger).where(eq(attendanceLedger.employeeId, emp.id));

  // Read-only: computes days but persists nothing.
  const computed = await getLedgerForEmployee(empUser, START, END, NOW, { persist: false });
  assert.ok(computed.some((d) => d.totalHours > 0), "read-only path still computes the worked day");
  assert.equal((await ledgerRows()).length, 0, "persist:false must write no ledger rows");

  // Default: the write-through persists the ledger.
  await getLedgerForEmployee(empUser, START, END, NOW);
  assert.ok((await ledgerRows()).length > 0, "default persists the ledger");
});
