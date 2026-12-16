-- Rollback for migration 20261215000001_phase_f_g_h_i_foundations
-- Run ONLY against a backed-up database after verifying zero active dependent traffic.

DROP POLICY IF EXISTS "rls_tenant_isolation_report_export_jobs" ON "public"."report_export_jobs";
DROP TABLE IF EXISTS "public"."report_export_jobs";

DROP POLICY IF EXISTS "rls_tenant_isolation_ai_usage_records" ON "public"."ai_usage_records";
DROP TABLE IF EXISTS "public"."ai_usage_records";

DROP FUNCTION IF EXISTS "public"."fn_auth_list_user_sessions"(UUID);

DROP INDEX IF EXISTS "public"."documents_organization_id_scan_status_idx";
ALTER TABLE "public"."documents"
  DROP COLUMN IF EXISTS "expiry_alerted_at",
  DROP COLUMN IF EXISTS "quarantined_at",
  DROP COLUMN IF EXISTS "scanned_at",
  DROP COLUMN IF EXISTS "scan_detail",
  DROP COLUMN IF EXISTS "scan_engine",
  DROP COLUMN IF EXISTS "scan_status",
  DROP COLUMN IF EXISTS "sha256_hex",
  DROP COLUMN IF EXISTS "storage_bucket";

DROP TYPE IF EXISTS "ReportExportStatus";
DROP TYPE IF EXISTS "DocumentScanStatus";
