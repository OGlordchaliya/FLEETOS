-- Rollback SQL for 20261231000004_adaptive_hardening_closure

DROP INDEX IF EXISTS "public"."trips_org_unassigned_window_idx";
DROP INDEX IF EXISTS "public"."vehicle_assignments_org_active_pairs_idx";
DROP INDEX IF EXISTS "public"."drivers_organization_id_archived_at_created_at_idx";
DROP INDEX IF EXISTS "public"."vehicles_organization_id_status_created_at_idx";
CREATE INDEX IF NOT EXISTS "vehicles_organization_id_status_idx" ON "public"."vehicles"("organization_id", "status");

DROP POLICY IF EXISTS "rls_tenant_isolation_audit_outbox" ON "public"."audit_outbox";
DROP TABLE IF EXISTS "public"."audit_outbox";
DROP TYPE IF EXISTS "AuditOutboxStatus";

DROP INDEX IF EXISTS "public"."audit_logs_org_idempotency_uidx";
ALTER TABLE "public"."audit_logs" DROP COLUMN IF EXISTS "idempotency_key";
