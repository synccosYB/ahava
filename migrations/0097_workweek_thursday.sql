-- Workweek starts Thursday (workweekStartDay = 4) in the stored policy data,
-- matching the owner's rule: overtime is hours over 40 in the Thu–Wed workweek.
--
-- Background: the engine default is already 4 (Thursday) and the client timesheet
-- anchors its week on Thursday, but a seeded "Default Attendance Policy" carried
-- workweekStartDay 0 (Sunday) in its stored rules, and the engine reads the stored
-- value first (att.workweekStartDay ?? default). That silently split a Thu–Wed
-- period across two overtime weeks, under-counting weekly OT (e.g. 54h34m worked
-- showed ~58m OT instead of 14h34m). The live engine now also forces this value
-- (server/payrollEngine.ts) so the fix holds even if this migration does not reach
-- a given database; this corrects the stored data so every path agrees.
--
-- Already-exported payroll batches froze their own workweekStartDay onto each
-- record and reconcile from that snapshot, so already-paid periods are unaffected;
-- only live / future computations change.
UPDATE "policy_rules" AS pr
SET "rules" = jsonb_set(pr."rules", '{workweekStartDay}', '4'::jsonb, true),
    "updated_at" = now()
FROM "policies" AS p
JOIN "policy_types" AS pt ON pt."id" = p."policy_type_id"
WHERE pr."policy_id" = p."id"
  AND pt."key" = 'attendance'
  AND COALESCE(pr."rules" ->> 'workweekStartDay', '4') <> '4';
