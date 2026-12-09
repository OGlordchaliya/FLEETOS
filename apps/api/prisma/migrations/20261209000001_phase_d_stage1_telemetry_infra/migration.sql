-- Phase D Stage 1: Canonical telemetry normalization fields, tenant-scoped dead-letter storage with FORCE RLS,
-- and narrow organization-listing helper for background sweepers without broadening core tenant table privileges.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DeadLetterStatus') THEN
    CREATE TYPE "DeadLetterStatus" AS ENUM ('PENDING', 'REQUEUED', 'DISCARDED');
  END IF;
END $$;

-- Additive nullable canonical telemetry columns (does not alter PostGIS triggers/GiST indexes).
ALTER TABLE "public"."vehicle_locations"
  ADD COLUMN IF NOT EXISTS "fuel_level_pct" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "sensors_json" JSONB,
  ADD COLUMN IF NOT EXISTS "ingest_protocol" VARCHAR(32);

ALTER TABLE "public"."telemetry_events"
  ADD COLUMN IF NOT EXISTS "fuel_level_pct" DOUBLE PRECISION,
  ADD COLUMN IF NOT EXISTS "sensors_json" JSONB,
  ADD COLUMN IF NOT EXISTS "ingest_protocol" VARCHAR(32);

-- Tenant-scoped dead-letter queue ledger for failed asynchronous telemetry batches.
CREATE TABLE IF NOT EXISTS "public"."telemetry_dead_letters" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "integration_config_id" UUID,
  "job_id" VARCHAR(128) NOT NULL,
  "queue_name" VARCHAR(64) NOT NULL,
  "ingest_protocol" VARCHAR(32) NOT NULL DEFAULT 'WEBHOOK',
  "payload_json" JSONB NOT NULL,
  "error_message" TEXT NOT NULL,
  "attempts_made" INTEGER NOT NULL DEFAULT 0,
  "status" "DeadLetterStatus" NOT NULL DEFAULT 'PENDING',
  "requeued_at" TIMESTAMPTZ(6),
  "resolved_by_id" UUID,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "telemetry_dead_letters_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "telemetry_dead_letters_organization_id_status_created_at_idx"
  ON "public"."telemetry_dead_letters"("organization_id", "status", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "telemetry_dead_letters_integration_config_id_created_at_idx"
  ON "public"."telemetry_dead_letters"("integration_config_id", "created_at" DESC);

ALTER TABLE "public"."telemetry_dead_letters"
  DROP CONSTRAINT IF EXISTS "telemetry_dead_letters_organization_id_fkey",
  ADD CONSTRAINT "telemetry_dead_letters_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."telemetry_dead_letters"
  DROP CONSTRAINT IF EXISTS "telemetry_dead_letters_integration_config_id_fkey",
  ADD CONSTRAINT "telemetry_dead_letters_integration_config_id_fkey"
    FOREIGN KEY ("integration_config_id") REFERENCES "public"."integration_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Strict fail-closed RLS + explicit fleetos_app grants (zero core privileges for fleetos_auth / fleetos_auth_definer).
REVOKE ALL ON TABLE "public"."telemetry_dead_letters" FROM PUBLIC, "fleetos_auth", "fleetos_auth_definer";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."telemetry_dead_letters" TO "fleetos_app";

ALTER TABLE "public"."telemetry_dead_letters" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."telemetry_dead_letters" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "rls_tenant_isolation_telemetry_dead_letters" ON "public"."telemetry_dead_letters";
CREATE POLICY "rls_tenant_isolation_telemetry_dead_letters"
  ON "public"."telemetry_dead_letters"
  AS PERMISSIVE
  FOR ALL
  TO "fleetos_app"
  USING ("organization_id" = "public"."fn_current_tenant_id"())
  WITH CHECK ("organization_id" = "public"."fn_current_tenant_id"());

-- Narrow pagination helper reading strictly public.organizations so background sweepers enumerate active
-- tenants cleanly and execute every webhook_receipts/gps_devices mutation inside runInTenantTransaction().
CREATE OR REPLACE FUNCTION "public"."fn_gps_list_active_organization_ids"(
  "p_after_id" UUID DEFAULT NULL,
  "p_limit" INTEGER DEFAULT 100
)
RETURNS TABLE (
  "id" UUID
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT o."id"
  FROM "public"."organizations" o
  WHERE o."status" <> 'SUSPENDED'
    AND ("p_after_id" IS NULL OR o."id" > "p_after_id")
  ORDER BY o."id" ASC
  LIMIT LEAST(GREATEST(COALESCE("p_limit", 100), 1), 200);
$$;

ALTER FUNCTION "public"."fn_gps_list_active_organization_ids"(UUID, INTEGER) OWNER TO "fleetos_auth_definer";
REVOKE ALL ON FUNCTION "public"."fn_gps_list_active_organization_ids"(UUID, INTEGER) FROM PUBLIC, "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_gps_list_active_organization_ids"(UUID, INTEGER) TO "fleetos_auth";
