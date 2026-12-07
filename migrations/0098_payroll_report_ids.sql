-- Human-readable Payroll IDs, assigned when a batch is sent to its payroll
-- company. One ID per report file (per batch × paying company × location
-- slice): code PR-{year}-{seq}-{LOCATION}-{PAYINGCOMPANY}. `seq` comes from a
-- per-year counter (payroll_id_sequences). IDs are stable across re-sends of
-- the same slice (keyed by slice_key).
CREATE TABLE IF NOT EXISTS "payroll_report_ids" (
  "id" varchar PRIMARY KEY DEFAULT gen_random_uuid(),
  "payroll_export_id" varchar NOT NULL REFERENCES "payroll_exports"("id") ON DELETE CASCADE,
  "payroll_id" varchar(120) NOT NULL,
  "seq" integer NOT NULL,
  "seq_year" integer NOT NULL,
  "slice_key" varchar(420) NOT NULL,
  "company_id" varchar REFERENCES "companies"("id"),
  "company_label" varchar(200) NOT NULL,
  "location_label" varchar(200),
  "assigned_at" timestamp DEFAULT now(),
  "assigned_by" varchar REFERENCES "users"("id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "payroll_report_ids_export_idx" ON "payroll_report_ids" ("payroll_export_id");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_report_ids_slice_unique" ON "payroll_report_ids" ("payroll_export_id", "slice_key");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "payroll_report_ids_year_seq_unique" ON "payroll_report_ids" ("seq_year", "seq");
--> statement-breakpoint
-- Per-year sequence counter for Payroll IDs (one row per calendar year).
CREATE TABLE IF NOT EXISTS "payroll_id_sequences" (
  "year" integer PRIMARY KEY,
  "last_seq" integer NOT NULL DEFAULT 0
);
