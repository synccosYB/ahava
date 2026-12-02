-- Make overtime WEEKLY-ONLY in the stored policy data, matching the owner's rule:
-- overtime is hours over 40 in the Thu–Wed workweek, computed over ALL actual
-- worked hours regardless of schedule.
--
-- Background: #119 changed only the engine's fallback default (otThresholdDaily
-- -> null). But the seeded "Default Attendance Policy" still carried an 8h daily
-- threshold in its stored rules, and the engine reads the stored value first
-- (att.otThresholdDaily ?? default) — so daily overtime kept firing in
-- production. And non-scheduled ("holiday") days were dropped from the weekly
-- threshold (holidayOtExclusion), so working outside one's schedule under-counted
-- weekly OT. This migrates the stored data to match the intended behavior.
--
-- Already-exported payroll batches froze their own thresholds onto each record
-- and reconcile from that snapshot, so already-paid periods are unaffected; only
-- live / future computations change.

-- 1) No daily overtime: null the daily threshold on every attendance policy.
--    (Daily double-time is nested under the daily-OT rule, so this disables it
--    too.) Only touches policies that currently have a daily threshold set.
UPDATE "policy_rules" AS pr
SET "rules" = jsonb_set(pr."rules", '{otThresholdDaily}', 'null'::jsonb, true),
    "updated_at" = now()
FROM "policies" AS p
JOIN "policy_types" AS pt ON pt."id" = p."policy_type_id"
WHERE pr."policy_id" = p."id"
  AND pt."key" = 'attendance'
  AND COALESCE(pr."rules" ->> 'otThresholdDaily', '') <> '';
--> statement-breakpoint

-- 2) Count ALL actual worked hours toward the weekly 40h threshold, regardless of
--    schedule: turn OFF holiday-OT-exclusion on every PTO policy. Previously hours
--    worked on a non-scheduled ("holiday") day were excluded from the weekly
--    overtime total (and from daily OT), so working outside one's schedule
--    under-counted overtime. Only touches policies not already set to false.
UPDATE "policy_rules" AS pr
SET "rules" = jsonb_set(pr."rules", '{holidayOtExclusion}', 'false'::jsonb, true),
    "updated_at" = now()
FROM "policies" AS p
JOIN "policy_types" AS pt ON pt."id" = p."policy_type_id"
WHERE pr."policy_id" = p."id"
  AND pt."key" = 'pto'
  AND COALESCE(pr."rules" ->> 'holidayOtExclusion', 'true') <> 'false';
