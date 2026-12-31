-- FleetOS Adaptive Fleet Operations:
--   1. Progressive / nullable operational onboarding columns on vehicles, drivers, trips, and telemetry_events.
--   2. Independent GPS device telemetry snapshots (`last_*`) + nullable `telemetry_events.vehicle_id`.
--   3. Strict database-level `DataOrigin` separation (`DEVELOPMENT`, `DEMONSTRATION`, `PRODUCTION` default).
-- Strictly additive & preserves all 30 FORCE RLS policies and PostGIS geometry sync triggers.
-- Rollback SQL: infra/scripts/rollback-adaptive-fleet-ops.sql

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DataOrigin') THEN
    CREATE TYPE "DataOrigin" AS ENUM ('DEVELOPMENT', 'DEMONSTRATION', 'PRODUCTION');
  END IF;
END $$;

-- 1. Progressive optional fields & data_origin on core fleet tables
ALTER TABLE "public"."vehicles"
  ALTER COLUMN "vehicle_type" SET DEFAULT 'UNSPECIFIED',
  ALTER COLUMN "manufacturer" DROP NOT NULL,
  ALTER COLUMN "model" DROP NOT NULL,
  ALTER COLUMN "year" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "notes" TEXT,
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

ALTER TABLE "public"."vehicles"
  DROP CONSTRAINT IF EXISTS "vehicles_year_range_chk",
  ADD CONSTRAINT "vehicles_year_range_chk" CHECK ("year" IS NULL OR ("year" >= 1950 AND "year" <= 2100));

CREATE INDEX IF NOT EXISTS "vehicles_org_data_origin_idx"
  ON "public"."vehicles"("organization_id", "data_origin");

ALTER TABLE "public"."drivers"
  ALTER COLUMN "licence_number" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

CREATE INDEX IF NOT EXISTS "drivers_org_data_origin_idx"
  ON "public"."drivers"("organization_id", "data_origin");

ALTER TABLE "public"."routes"
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

ALTER TABLE "public"."trips"
  ALTER COLUMN "vehicle_id" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

ALTER TABLE "public"."trips"
  DROP CONSTRAINT IF EXISTS "trips_vehicle_id_fkey",
  ADD CONSTRAINT "trips_vehicle_id_fkey"
    FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "trips_org_data_origin_idx"
  ON "public"."trips"("organization_id", "data_origin");

ALTER TABLE "public"."fuel_records"
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

ALTER TABLE "public"."maintenance_schedules"
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

ALTER TABLE "public"."maintenance_records"
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

ALTER TABLE "public"."documents"
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

ALTER TABLE "public"."alerts"
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

ALTER TABLE "public"."integration_configs"
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

-- 2. Independent GPS device telemetry snapshots & unassigned telemetry preservation
ALTER TABLE "public"."gps_devices"
  ADD COLUMN IF NOT EXISTS "last_latitude" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "last_longitude" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "last_speed_kmh" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "last_heading" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "last_ignition_on" BOOLEAN,
  ADD COLUMN IF NOT EXISTS "last_odometer_km" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "last_accuracy_meters" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "last_fuel_level_pct" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "last_sensors_json" JSONB,
  ADD COLUMN IF NOT EXISTS "last_ingest_protocol" VARCHAR(32),
  ADD COLUMN IF NOT EXISTS "last_data_source" "TelemetryDataSource",
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

CREATE INDEX IF NOT EXISTS "gps_devices_org_data_origin_idx"
  ON "public"."gps_devices"("organization_id", "data_origin");

ALTER TABLE "public"."vehicle_locations"
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

ALTER TABLE "public"."telemetry_events"
  ALTER COLUMN "vehicle_id" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "data_origin" "DataOrigin" NOT NULL DEFAULT 'PRODUCTION';

ALTER TABLE "public"."telemetry_events"
  DROP CONSTRAINT IF EXISTS "telemetry_events_vehicle_id_fkey",
  ADD CONSTRAINT "telemetry_events_vehicle_id_fkey"
    FOREIGN KEY ("vehicle_id") REFERENCES "public"."vehicles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "telemetry_events_org_device_recorded_idx"
  ON "public"."telemetry_events"("organization_id", "device_id", "recorded_at" DESC);

CREATE INDEX IF NOT EXISTS "telemetry_events_org_data_origin_idx"
  ON "public"."telemetry_events"("organization_id", "data_origin");
