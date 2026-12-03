-- Split pay / overflow payee (Yenty Klein case).
-- Cap an employee's own (W-2) check at a fixed number of hours per workweek and
-- route every hour above the cap to a separate overflow payee at the regular
-- rate, straight-time. All columns default to OFF / NULL so existing employees
-- are unaffected until an admin turns split pay on for someone.
ALTER TABLE "user_employment_profiles"
  ADD COLUMN IF NOT EXISTS "split_pay_enabled" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "user_employment_profiles"
  ADD COLUMN IF NOT EXISTS "split_pay_weekly_cap_hours" real;
--> statement-breakpoint
ALTER TABLE "user_employment_profiles"
  ADD COLUMN IF NOT EXISTS "split_pay_overflow_type" varchar(20);
--> statement-breakpoint
ALTER TABLE "user_employment_profiles"
  ADD COLUMN IF NOT EXISTS "split_pay_overflow_payee_name" varchar(200);
--> statement-breakpoint
ALTER TABLE "user_employment_profiles"
  ADD COLUMN IF NOT EXISTS "split_pay_overflow_payee_tax_id" varchar(40);
--> statement-breakpoint
ALTER TABLE "user_employment_profiles"
  ADD COLUMN IF NOT EXISTS "split_pay_overflow_employee_id" varchar;
--> statement-breakpoint
ALTER TABLE "user_employment_profiles"
  ADD COLUMN IF NOT EXISTS "split_pay_overflow_memo" varchar(500);
--> statement-breakpoint
-- Per-batch-record overflow snapshot: when a split-pay employee's hours are split
-- at batch creation, the overflow line is written as its own row(s) with the
-- overflow payee frozen here, so a sent batch recomputes identically and reports
-- attribute the line without re-reading the live config.
ALTER TABLE "payroll_batch_records"
  ADD COLUMN IF NOT EXISTS "is_split_overflow" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "payroll_batch_records"
  ADD COLUMN IF NOT EXISTS "overflow_payee_name" varchar(200);
--> statement-breakpoint
ALTER TABLE "payroll_batch_records"
  ADD COLUMN IF NOT EXISTS "overflow_payee_tax_id" varchar(40);
--> statement-breakpoint
ALTER TABLE "payroll_batch_records"
  ADD COLUMN IF NOT EXISTS "overflow_payee_type" varchar(20);
--> statement-breakpoint
ALTER TABLE "payroll_batch_records"
  ADD COLUMN IF NOT EXISTS "overflow_payee_employee_id" varchar;
--> statement-breakpoint
ALTER TABLE "payroll_batch_records"
  ADD COLUMN IF NOT EXISTS "overflow_payee_memo" varchar(500);
