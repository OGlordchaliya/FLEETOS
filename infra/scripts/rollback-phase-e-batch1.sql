-- Rollback for migration 20261231000001_phase_e_batch1_integrity_and_onboarding
-- Run ONLY after verifying zero active dependent import records.

DROP POLICY IF EXISTS "rls_tenant_isolation_data_import_jobs" ON "public"."data_import_jobs";
DROP TABLE IF EXISTS "public"."data_import_jobs";

DROP TYPE IF EXISTS "ImportJobStatus";
DROP TYPE IF EXISTS "ImportSourceFormat";
DROP TYPE IF EXISTS "ImportEntityType";

ALTER TABLE "public"."trips" DROP CONSTRAINT IF EXISTS "trips_arrival_after_departure_chk";
ALTER TABLE "public"."maintenance_records" DROP CONSTRAINT IF EXISTS "maintenance_records_non_negative_chk";
ALTER TABLE "public"."fuel_records" DROP CONSTRAINT IF EXISTS "fuel_records_positive_liters_chk";
ALTER TABLE "public"."vehicles" DROP CONSTRAINT IF EXISTS "vehicles_year_range_chk";
ALTER TABLE "public"."vehicles" DROP CONSTRAINT IF EXISTS "vehicles_odometer_non_negative_chk";

DROP INDEX IF EXISTS "public"."drivers_org_active_user_uidx";
DROP INDEX IF EXISTS "public"."vehicle_assignments_active_driver_uidx";
DROP INDEX IF EXISTS "public"."vehicle_assignments_active_vehicle_uidx";

ALTER TABLE "public"."organizations"
  DROP COLUMN IF EXISTS "onboarding_dismissed_at",
  DROP COLUMN IF EXISTS "onboarding_completed_at",
  DROP COLUMN IF EXISTS "fleet_size_target",
  DROP COLUMN IF EXISTS "country_code",
  DROP COLUMN IF EXISTS "contact_phone",
  DROP COLUMN IF EXISTS "contact_email";
