-- Backfill the Manager-section permissions onto existing manager roles.
--
-- The Manager sidebar section (PR #148) gates its items on admin-configurable
-- permissions: Employees on `users.edit` (edit-by-default) and Punch Changes on
-- `audit.view`. seed.ts grants these to the "Location Manager" and "Department
-- Manager" roles for fresh databases; this migration backfills them onto an
-- already-seeded (production) database so the new items appear without an admin
-- toggling each one by hand.
--
-- Idempotent: only touches the two named system roles, only grants permissions
-- that already exist, and relies on the (role_id, permission_id) unique
-- constraint to skip grants that are already present.
INSERT INTO "role_permissions" ("role_id", "permission_id")
SELECT r."id", p."id"
FROM "roles" r
JOIN "permissions" p ON p."key" IN ('users.edit', 'audit.view')
WHERE r."name" IN ('Location Manager', 'Department Manager')
ON CONFLICT ("role_id", "permission_id") DO NOTHING;
