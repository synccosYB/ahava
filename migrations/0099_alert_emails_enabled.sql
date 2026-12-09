-- Per-user opt-out from alert/warning emails (e.g. approaching overtime).
-- Only admins and department managers are ever recipients; this lets a specific
-- admin or manager be turned off without changing their access. Default true so
-- existing recipients keep getting emails until explicitly turned off.
ALTER TABLE "users"
  ADD COLUMN IF NOT EXISTS "alert_emails_enabled" boolean DEFAULT true NOT NULL;
