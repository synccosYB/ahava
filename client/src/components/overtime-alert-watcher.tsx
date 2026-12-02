/**
 * OvertimeAlertWatcher — the in-app heads-up that an employee is nearing weekly
 * overtime. Mounted once in the app layout; renders nothing itself.
 *
 * It polls the open `overtime_warning` system alerts (admins/managers only) and
 * pops a toast the moment a NEW one appears while someone is logged in — so an
 * admin doesn't have to sit on the Alerts page to notice. The standing count is
 * covered by the sidebar "Alerts" badge; this is the real-time nudge.
 *
 * Dedup: the background job raises at most one overtime_warning per employee per
 * workweek, and we remember which alert ids we've already toasted (per user, in
 * localStorage) so a reload doesn't re-announce them. The first poll of a
 * session seeds silently — we don't toast the existing backlog on login.
 *
 * The poll bypasses the server read-cache (`Cache-Control: no-store`): the alert
 * is created by a background job, not an HTTP mutation, so the per-user request
 * cache isn't invalidated when it appears.
 */
import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { useLocation } from "wouter";
import { useAuth } from "@/hooks/use-auth";
import { usePermissions } from "@/hooks/use-permissions";
import { useToast } from "@/hooks/use-toast";
import { ToastAction } from "@/components/ui/toast";
import type { SystemAlert } from "@shared/schema";
import {
  OVERTIME_WARNING_TYPE,
  seenAlertsKey,
  newAlertIds,
  overtimeToastText,
} from "@/lib/alertNotifications";

type AlertWithName = SystemAlert & { employeeName?: string | null };

const POLL_MS = 60_000;

export function OvertimeAlertWatcher() {
  const { user } = useAuth();
  const { has } = usePermissions();
  const { toast } = useToast();
  const [, navigate] = useLocation();

  const isManager = user?.role === "manager" || user?.role === "admin";
  const canView = isManager && has("alerts.view");

  // Ids already surfaced (null = not loaded from storage yet). seededRef guards
  // the first poll so we don't toast the standing backlog on login.
  const seenRef = useRef<Set<string> | null>(null);
  const seededRef = useRef(false);

  // Start fresh if the signed-in user changes.
  useEffect(() => {
    seenRef.current = null;
    seededRef.current = false;
  }, [user?.id]);

  const { data } = useQuery<AlertWithName[]>({
    queryKey: ["/api/alerts", "overtime-watch", user?.id],
    enabled: canView,
    refetchInterval: POLL_MS,
    queryFn: async ({ signal }) => {
      const res = await fetch(`/api/alerts?status=open&type=${OVERTIME_WARNING_TYPE}`, {
        credentials: "include",
        cache: "no-store",
        headers: { "Cache-Control": "no-store" },
        signal,
      });
      if (!res.ok) throw new Error("Failed to fetch overtime alerts");
      return res.json();
    },
  });

  useEffect(() => {
    if (!canView || !data) return;

    const persist = (seen: Set<string>) => {
      try {
        localStorage.setItem(seenAlertsKey(user?.id), JSON.stringify([...seen]));
      } catch {
        /* storage blocked (private mode) — in-memory dedup still holds this session */
      }
    };

    // Lazy-load the per-user seen set on first run this session.
    if (seenRef.current === null) {
      const stored = new Set<string>();
      try {
        const raw = localStorage.getItem(seenAlertsKey(user?.id));
        if (raw) for (const id of JSON.parse(raw) as string[]) stored.add(id);
      } catch {
        /* ignore */
      }
      seenRef.current = stored;
    }
    const seen = seenRef.current;

    const currentIds = data.map((a) => a.id);
    const fresh = newAlertIds(currentIds, seen);

    // First poll of the session: adopt the backlog silently, no toast.
    if (!seededRef.current) {
      seededRef.current = true;
      for (const id of currentIds) seen.add(id);
      persist(seen);
      return;
    }

    if (fresh.length === 0) {
      // Keep the record from growing forever: drop ids that are no longer open.
      const open = new Set(currentIds);
      let changed = false;
      for (const id of [...seen]) {
        if (!open.has(id)) {
          seen.delete(id);
          changed = true;
        }
      }
      if (changed) persist(seen);
      return;
    }

    const freshAlerts = data.filter((a) => fresh.includes(a.id));
    for (const id of fresh) seen.add(id);
    persist(seen);

    const names = freshAlerts.map((a) => a.employeeName || "An employee");
    const { title, description } = overtimeToastText(names);
    // For a single alert, the server message is richer (includes the hours).
    const body =
      freshAlerts.length === 1 && freshAlerts[0].message ? freshAlerts[0].message : description;

    toast({
      title,
      description: body,
      duration: 12_000,
      action: (
        <ToastAction altText="View alerts" onClick={() => navigate("/alerts")}>
          View
        </ToastAction>
      ),
    });
  }, [data, canView, user?.id, toast, navigate]);

  return null;
}
