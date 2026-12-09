-- Reversal / Rollback Script for FleetOS Phase D Stage 1 Telemetry Infrastructure Migration
-- Safely reverts Stage 1 additive columns, tenant-scoped dead-letter storage, and sweeper pagination
-- while preserving all Phase A-C coordinates, PostGIS geometry triggers, GiST indexes, and 25-table RLS policies.

REVOKE ALL ON FUNCTION "public"."fn_gps_list_active_organization_ids"(UUID, INTEGER) FROM PUBLIC, "fleetos_app", "fleetos_auth";
DROP FUNCTION IF EXISTS "public"."fn_gps_list_active_organization_ids"(UUID, INTEGER);

DROP POLICY IF EXISTS "rls_tenant_isolation_telemetry_dead_letters" ON "public"."telemetry_dead_letters";
DROP TABLE IF EXISTS "public"."telemetry_dead_letters";
DROP TYPE IF EXISTS "DeadLetterStatus";

ALTER TABLE "public"."telemetry_events"
  DROP COLUMN IF EXISTS "ingest_protocol",
  DROP COLUMN IF EXISTS "sensors_json",
  DROP COLUMN IF EXISTS "fuel_level_pct";

ALTER TABLE "public"."vehicle_locations"
  DROP COLUMN IF EXISTS "ingest_protocol",
  DROP COLUMN IF EXISTS "sensors_json",
  DROP COLUMN IF EXISTS "fuel_level_pct";
