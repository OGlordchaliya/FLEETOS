-- Reversal / Rollback Script for FleetOS Phase C PostGIS Spatial Migration
-- Safe to run if Phase C spatial columns, triggers, and GiST indexes need to be reverted
-- while preserving all canonical lat/lng coordinates and Phase B RLS policies.

DROP TRIGGER IF EXISTS "trg_geofences_sync_geom" ON "geofences";
DROP TRIGGER IF EXISTS "trg_telemetry_events_sync_geom" ON "telemetry_events";
DROP TRIGGER IF EXISTS "trg_vehicle_locations_sync_geom" ON "vehicle_locations";

DROP FUNCTION IF EXISTS "public"."fn_sync_geofence_geom"();
DROP FUNCTION IF EXISTS "public"."fn_sync_lat_lng_point_geom"();

DROP INDEX IF EXISTS "geofences_center_geom_gist_idx";
DROP INDEX IF EXISTS "geofences_boundary_geom_gist_idx";
DROP INDEX IF EXISTS "telemetry_events_geom_gist_idx";
DROP INDEX IF EXISTS "vehicle_locations_geog_gist_idx";
DROP INDEX IF EXISTS "vehicle_locations_geom_gist_idx";

ALTER TABLE "geofences"
  DROP COLUMN IF EXISTS "boundary_geom",
  DROP COLUMN IF EXISTS "center_geom";

ALTER TABLE "telemetry_events"
  DROP COLUMN IF EXISTS "geom";

ALTER TABLE "vehicle_locations"
  DROP COLUMN IF EXISTS "geom";
