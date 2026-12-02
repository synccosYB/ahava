/**
 * Pure helpers for the in-app overtime-alert heads-up (sidebar badge + popup).
 *
 * The server raises a `overtime_warning` system alert when an employee's running
 * weekly hours reach the lead margin before the weekly overtime threshold (e.g.
 * 39:45 for a 40h week). These helpers decide which of those alerts are *new*
 * since we last surfaced them, so the client can toast once per alert without
 * re-announcing the standing backlog. Kept free of React/DOM imports so it can
 * be unit-tested directly with tsx.
 */

/** Matches the server alert `type` in server/services/overtimeWarning.ts. */
export const OVERTIME_WARNING_TYPE = "overtime_warning";

/** Per-user localStorage key for the ids we've already popped a toast for. */
export function seenAlertsKey(userId: string | undefined): string {
  return `ahava.overtimeAlerts.seen.${userId ?? "anon"}`;
}

/** Ids present now that we have NOT already surfaced (order preserved). */
export function newAlertIds(currentIds: string[], seen: Set<string>): string[] {
  return currentIds.filter((id) => !seen.has(id));
}

/**
 * Title + description for the overtime toast. One newly-nearing employee reads
 * naturally; several are rolled into a single line (the toast stack shows one at
 * a time, so we must not fire N competing toasts).
 */
export function overtimeToastText(names: string[]): { title: string; description: string } {
  const unique = Array.from(new Set(names.filter((n) => n && n.trim())));
  if (unique.length <= 1) {
    const who = unique[0] ?? "An employee";
    return { title: "Overtime warning", description: `${who} is nearing weekly overtime.` };
  }
  return {
    title: "Overtime warning",
    description: `${unique.length} employees are nearing weekly overtime: ${unique.join(", ")}.`,
  };
}
