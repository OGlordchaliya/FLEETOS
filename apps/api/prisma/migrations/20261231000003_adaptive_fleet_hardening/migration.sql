-- FleetOS Adaptive Fleet Hardening (P1-02 / P2-01 / P2-02 / P2-03):
--   1. Optimistic concurrency control version column on trips.
--   2. Composite indexes for concurrent trip overlap checks, deterministic GPS device selection,
--      and database-side dashboard/inbox aggregations.
-- Strictly additive & preserves all 30 FORCE RLS policies.
-- Rollback SQL: infra/scripts/rollback-adaptive-fleet-hardening.sql

ALTER TABLE "public"."trips"
  ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;

CREATE INDEX IF NOT EXISTS "trips_org_vehicle_active_window_idx"
  ON "public"."trips"("organization_id", "vehicle_id", "status", "planned_departure", "expected_arrival");

CREATE INDEX IF NOT EXISTS "trips_org_driver_active_window_idx"
  ON "public"."trips"("organization_id", "driver_id", "status", "planned_departure", "expected_arrival");

CREATE INDEX IF NOT EXISTS "gps_devices_org_vehicle_latest_idx"
  ON "public"."gps_devices"("organization_id", "vehicle_id", "last_telemetry_at" DESC NULLS LAST, "updated_at" DESC, "id" DESC);

CREATE INDEX IF NOT EXISTS "alerts_org_origin_status_priority_idx"
  ON "public"."alerts"("organization_id", "data_origin", "status", "priority");

CREATE INDEX IF NOT EXISTS "fuel_records_org_origin_recorded_idx"
  ON "public"."fuel_records"("organization_id", "data_origin", "recorded_at" DESC);

CREATE INDEX IF NOT EXISTS "maintenance_records_org_origin_serviced_idx"
  ON "public"."maintenance_records"("organization_id", "data_origin", "serviced_at" DESC);
