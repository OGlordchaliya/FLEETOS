-- FleetOS Adaptive Hardening Final Closure:
--   1. Audit idempotency key on audit_logs (`audit_logs_org_idempotency_uidx`) preventing duplicate retry records.
--   2. Tenant-scoped transactional audit_outbox table (31st FORCE RLS table, zero fleetos_auth grants).
--   3. Database-side Operations Inbox & dispatch concurrency partial/composite indexes.
-- Strictly additive & preserves all existing RLS policies and PostGIS triggers.
-- Rollback SQL: infra/scripts/rollback-adaptive-hardening-closure.sql

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AuditOutboxStatus') THEN
    CREATE TYPE "AuditOutboxStatus" AS ENUM ('PENDING', 'DELIVERED', 'FAILED');
  END IF;
END $$;

ALTER TABLE "public"."audit_logs"
  ADD COLUMN IF NOT EXISTS "idempotency_key" VARCHAR(180);

CREATE UNIQUE INDEX IF NOT EXISTS "audit_logs_org_idempotency_uidx"
  ON "public"."audit_logs"("organization_id", "idempotency_key")
  WHERE "organization_id" IS NOT NULL AND "idempotency_key" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "public"."audit_outbox" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "organization_id" UUID NOT NULL,
  "actor_user_id" UUID,
  "action" VARCHAR(120) NOT NULL,
  "resource_type" VARCHAR(80) NOT NULL,
  "resource_id" VARCHAR(120),
  "idempotency_key" VARCHAR(180) NOT NULL,
  "metadata_json" JSONB,
  "ip_address" VARCHAR(64),
  "user_agent" VARCHAR(512),
  "status" "AuditOutboxStatus" NOT NULL DEFAULT 'PENDING',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_error" TEXT,
  "next_retry_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "delivered_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "audit_outbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "audit_outbox_organization_id_idempotency_key_key"
  ON "public"."audit_outbox"("organization_id", "idempotency_key");

CREATE INDEX IF NOT EXISTS "audit_outbox_organization_id_status_next_retry_at_idx"
  ON "public"."audit_outbox"("organization_id", "status", "next_retry_at");

CREATE INDEX IF NOT EXISTS "audit_outbox_organization_id_created_at_idx"
  ON "public"."audit_outbox"("organization_id", "created_at" DESC);

ALTER TABLE "public"."audit_outbox"
  DROP CONSTRAINT IF EXISTS "audit_outbox_organization_id_fkey",
  ADD CONSTRAINT "audit_outbox_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

REVOKE ALL ON TABLE "public"."audit_outbox" FROM PUBLIC, "fleetos_auth", "fleetos_auth_definer";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."audit_outbox" TO "fleetos_app";

ALTER TABLE "public"."audit_outbox" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."audit_outbox" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "rls_tenant_isolation_audit_outbox" ON "public"."audit_outbox";
CREATE POLICY "rls_tenant_isolation_audit_outbox"
  ON "public"."audit_outbox"
  AS PERMISSIVE
  FOR ALL
  TO "fleetos_app"
  USING ("organization_id" = "public"."fn_current_tenant_id"())
  WITH CHECK ("organization_id" = "public"."fn_current_tenant_id"());

-- Inbox SQL pagination & filter indexes
DROP INDEX IF EXISTS "public"."vehicles_organization_id_status_idx";
CREATE INDEX IF NOT EXISTS "vehicles_organization_id_status_created_at_idx"
  ON "public"."vehicles"("organization_id", "status", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "drivers_organization_id_archived_at_created_at_idx"
  ON "public"."drivers"("organization_id", "archived_at", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "vehicle_assignments_org_active_pairs_idx"
  ON "public"."vehicle_assignments"("organization_id", "is_active", "vehicle_id", "driver_id")
  WHERE "is_active" = true;

CREATE INDEX IF NOT EXISTS "trips_org_unassigned_window_idx"
  ON "public"."trips"("organization_id", "planned_departure" ASC)
  WHERE "status" IN ('PLANNED', 'ASSIGNED') AND ("vehicle_id" IS NULL OR "driver_id" IS NULL);
