-- Rollback SQL for 20261231000003_adaptive_fleet_hardening
DROP INDEX IF EXISTS "public"."maintenance_records_org_origin_serviced_idx";
DROP INDEX IF EXISTS "public"."fuel_records_org_origin_recorded_idx";
DROP INDEX IF EXISTS "public"."alerts_org_origin_status_priority_idx";
DROP INDEX IF EXISTS "public"."gps_devices_org_vehicle_latest_idx";
DROP INDEX IF EXISTS "public"."trips_org_driver_active_window_idx";
DROP INDEX IF EXISTS "public"."trips_org_vehicle_active_window_idx";

ALTER TABLE "public"."trips"
  DROP COLUMN IF EXISTS "version";
