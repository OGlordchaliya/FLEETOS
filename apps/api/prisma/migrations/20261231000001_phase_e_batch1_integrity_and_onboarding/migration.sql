-- Phase E Batch 1: Database Integrity Constraints, Customer Onboarding Profile & Secure Data Import Jobs
-- Strictly additive & fail-closed RLS (30th FORCE RLS table, fleetos_app only, zero fleetos_auth grants).
-- Rollback SQL: infra/scripts/rollback-phase-e-batch1.sql

-- 1. Organization onboarding profile metadata
ALTER TABLE "public"."organizations"
  ADD COLUMN IF NOT EXISTS "contact_email" VARCHAR(320),
  ADD COLUMN IF NOT EXISTS "contact_phone" VARCHAR(40),
  ADD COLUMN IF NOT EXISTS "country_code" VARCHAR(8),
  ADD COLUMN IF NOT EXISTS "fleet_size_target" INTEGER,
  ADD COLUMN IF NOT EXISTS "onboarding_completed_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "onboarding_dismissed_at" TIMESTAMPTZ(6);

-- 2. Phase E Database Integrity Partial Unique Indexes
-- Enforce single active driver per vehicle and single active vehicle per driver at DB level,
-- while preserving full historical assignment rows (is_active = false).
CREATE UNIQUE INDEX IF NOT EXISTS "vehicle_assignments_active_vehicle_uidx"
  ON "public"."vehicle_assignments"("organization_id", "vehicle_id")
  WHERE "is_active" = true;

CREATE UNIQUE INDEX IF NOT EXISTS "vehicle_assignments_active_driver_uidx"
  ON "public"."vehicle_assignments"("organization_id", "driver_id")
  WHERE "is_active" = true;

-- Ensure one active driver profile per user identity inside a tenant organization.
CREATE UNIQUE INDEX IF NOT EXISTS "drivers_org_active_user_uidx"
  ON "public"."drivers"("organization_id", "user_id")
  WHERE "user_id" IS NOT NULL AND "archived_at" IS NULL;

-- 3. Domain & Lifecycle CHECK constraints (idempotent guard)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehicles_odometer_non_negative_chk') THEN
    ALTER TABLE "public"."vehicles"
      ADD CONSTRAINT "vehicles_odometer_non_negative_chk" CHECK ("odometer_km" >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'vehicles_year_range_chk') THEN
    ALTER TABLE "public"."vehicles"
      ADD CONSTRAINT "vehicles_year_range_chk" CHECK ("year" >= 1950 AND "year" <= 2100);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'fuel_records_positive_liters_chk') THEN
    ALTER TABLE "public"."fuel_records"
      ADD CONSTRAINT "fuel_records_positive_liters_chk"
      CHECK ("liters" > 0 AND "cost_amount" >= 0 AND "odometer_km" >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'maintenance_records_non_negative_chk') THEN
    ALTER TABLE "public"."maintenance_records"
      ADD CONSTRAINT "maintenance_records_non_negative_chk"
      CHECK ("parts_cost" >= 0 AND "labor_cost" >= 0 AND "total_cost" >= 0 AND "downtime_hours" >= 0);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'trips_arrival_after_departure_chk') THEN
    ALTER TABLE "public"."trips"
      ADD CONSTRAINT "trips_arrival_after_departure_chk"
      CHECK ("expected_arrival" > "planned_departure");
  END IF;
END $$;

-- 4. Customer Data Import Jobs (CSV / XLSX preview, atomic commit, rollback & audit ledger)
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ImportEntityType') THEN
    CREATE TYPE "ImportEntityType" AS ENUM ('VEHICLES', 'DRIVERS', 'FUEL_RECORDS', 'ROUTES');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ImportSourceFormat') THEN
    CREATE TYPE "ImportSourceFormat" AS ENUM ('CSV', 'XLSX');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ImportJobStatus') THEN
    CREATE TYPE "ImportJobStatus" AS ENUM ('PREVIEWED', 'COMPLETED', 'FAILED', 'ROLLED_BACK');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "public"."data_import_jobs" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "created_by_id" UUID,
  "entity_type" "ImportEntityType" NOT NULL,
  "source_format" "ImportSourceFormat" NOT NULL,
  "file_name" VARCHAR(255) NOT NULL,
  "file_sha256" VARCHAR(64) NOT NULL,
  "status" "ImportJobStatus" NOT NULL DEFAULT 'PREVIEWED',
  "detected_headers_json" JSONB NOT NULL,
  "column_mapping_json" JSONB NOT NULL,
  "summary_json" JSONB NOT NULL,
  "errors_json" JSONB NOT NULL,
  "normalized_rows_json" JSONB,
  "imported_record_ids_json" JSONB,
  "executed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "data_import_jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "data_import_jobs_org_created_idx"
  ON "public"."data_import_jobs"("organization_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "data_import_jobs_org_status_idx"
  ON "public"."data_import_jobs"("organization_id", "status");

ALTER TABLE "public"."data_import_jobs"
  DROP CONSTRAINT IF EXISTS "data_import_jobs_organization_id_fkey",
  ADD CONSTRAINT "data_import_jobs_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."data_import_jobs"
  DROP CONSTRAINT IF EXISTS "data_import_jobs_created_by_id_fkey",
  ADD CONSTRAINT "data_import_jobs_created_by_id_fkey"
    FOREIGN KEY ("created_by_id") REFERENCES "public"."users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

REVOKE ALL ON TABLE "public"."data_import_jobs" FROM PUBLIC, "fleetos_auth", "fleetos_auth_definer";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."data_import_jobs" TO "fleetos_app";

ALTER TABLE "public"."data_import_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."data_import_jobs" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "rls_tenant_isolation_data_import_jobs" ON "public"."data_import_jobs";
CREATE POLICY "rls_tenant_isolation_data_import_jobs"
  ON "public"."data_import_jobs"
  AS PERMISSIVE
  FOR ALL
  TO "fleetos_app"
  USING ("organization_id" = "public"."fn_current_tenant_id"())
  WITH CHECK ("organization_id" = "public"."fn_current_tenant_id"());
