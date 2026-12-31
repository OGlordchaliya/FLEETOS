-- Safe additive rollback procedure for 20261231000002_adaptive_fleet_operations.
-- Fails cleanly rather than deleting NULL-valued records automatically if unassigned data already exists.

DROP INDEX IF EXISTS "public"."telemetry_events_org_data_origin_idx";
DROP INDEX IF EXISTS "public"."telemetry_events_org_device_recorded_idx";
DROP INDEX IF EXISTS "public"."gps_devices_org_data_origin_idx";
DROP INDEX IF EXISTS "public"."trips_org_data_origin_idx";
DROP INDEX IF EXISTS "public"."drivers_org_data_origin_idx";
DROP INDEX IF EXISTS "public"."vehicles_org_data_origin_idx";

ALTER TABLE "public"."gps_devices"
  DROP COLUMN IF EXISTS "data_origin",
  DROP COLUMN IF EXISTS "last_data_source",
  DROP COLUMN IF EXISTS "last_ingest_protocol",
  DROP COLUMN IF EXISTS "last_sensors_json",
  DROP COLUMN IF EXISTS "last_fuel_level_pct",
  DROP COLUMN IF EXISTS "last_accuracy_meters",
  DROP COLUMN IF EXISTS "last_odometer_km",
  DROP COLUMN IF EXISTS "last_ignition_on",
  DROP COLUMN IF EXISTS "last_heading",
  DROP COLUMN IF EXISTS "last_speed_kmh",
  DROP COLUMN IF EXISTS "last_longitude",
  DROP COLUMN IF EXISTS "last_latitude";

ALTER TABLE "public"."vehicle_locations" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."telemetry_events" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."integration_configs" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."alerts" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."documents" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."maintenance_records" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."maintenance_schedules" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."fuel_records" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."trips" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."routes" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."drivers" DROP COLUMN IF EXISTS "data_origin";
ALTER TABLE "public"."vehicles"
  DROP COLUMN IF EXISTS "data_origin",
  DROP COLUMN IF EXISTS "notes";
