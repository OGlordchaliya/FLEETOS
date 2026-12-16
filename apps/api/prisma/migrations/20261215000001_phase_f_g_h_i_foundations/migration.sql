-- FleetOS Phases F, G, H, I Additive Security & Feature Foundation Migration
-- Strictly additive & backward-compatible. Rollback SQL: infra/scripts/rollback-phase-fghi.sql

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'DocumentScanStatus') THEN
    CREATE TYPE "DocumentScanStatus" AS ENUM ('PENDING_SCAN', 'CLEAN', 'INFECTED', 'SCAN_FAILED', 'QUARANTINED');
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'ReportExportStatus') THEN
    CREATE TYPE "ReportExportStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'CANCELLED');
  END IF;
END $$;

-- Phase F: Document private storage integrity, fail-closed antivirus quarantine, and expiry tracking
ALTER TABLE "public"."documents"
  ADD COLUMN IF NOT EXISTS "storage_bucket" VARCHAR(120),
  ADD COLUMN IF NOT EXISTS "sha256_hex" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "scan_status" "DocumentScanStatus" NOT NULL DEFAULT 'PENDING_SCAN',
  ADD COLUMN IF NOT EXISTS "scan_engine" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "scan_detail" VARCHAR(500),
  ADD COLUMN IF NOT EXISTS "scanned_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "quarantined_at" TIMESTAMPTZ(6),
  ADD COLUMN IF NOT EXISTS "expiry_alerted_at" TIMESTAMPTZ(6);

CREATE INDEX IF NOT EXISTS "documents_organization_id_scan_status_idx"
  ON "public"."documents"("organization_id", "scan_status");

-- Phase G-02: Narrow SECURITY DEFINER session inventory lookup (never exposes refresh_token_hash)
CREATE OR REPLACE FUNCTION "public"."fn_auth_list_user_sessions"(
  "p_user_id" UUID
)
RETURNS TABLE (
  "id" UUID,
  "active_organization_id" UUID,
  "organization_name" TEXT,
  "ip_address" TEXT,
  "user_agent" TEXT,
  "created_at" TIMESTAMPTZ,
  "expires_at" TIMESTAMPTZ
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s."id",
    s."active_organization_id",
    o."name"::text,
    s."ip_address"::text,
    s."user_agent"::text,
    s."created_at",
    s."expires_at"
  FROM "public"."user_sessions" s
  INNER JOIN "public"."organizations" o ON o."id" = s."active_organization_id"
  WHERE "p_user_id" IS NOT NULL
    AND s."user_id" = "p_user_id"
    AND s."revoked_at" IS NULL
    AND s."expires_at" > NOW()
  ORDER BY s."created_at" DESC
  LIMIT 50;
$$;

ALTER FUNCTION "public"."fn_auth_list_user_sessions"(UUID) OWNER TO "fleetos_auth_definer";
REVOKE ALL ON FUNCTION "public"."fn_auth_list_user_sessions"(UUID) FROM PUBLIC, "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_list_user_sessions"(UUID) TO "fleetos_auth";

-- Phase H-04: Tenant-scoped AI usage & quota ledger (FORCE RLS, fleetos_app only)
CREATE TABLE IF NOT EXISTS "public"."ai_usage_records" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "period_month" VARCHAR(7) NOT NULL,
  "provider" VARCHAR(32) NOT NULL,
  "tool_name" VARCHAR(80),
  "tokens_used" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ai_usage_records_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "ai_usage_records_org_period_idx"
  ON "public"."ai_usage_records"("organization_id", "period_month");

CREATE INDEX IF NOT EXISTS "ai_usage_records_org_user_period_idx"
  ON "public"."ai_usage_records"("organization_id", "user_id", "period_month");

ALTER TABLE "public"."ai_usage_records"
  DROP CONSTRAINT IF EXISTS "ai_usage_records_organization_id_fkey",
  ADD CONSTRAINT "ai_usage_records_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

REVOKE ALL ON TABLE "public"."ai_usage_records" FROM PUBLIC, "fleetos_auth", "fleetos_auth_definer";
GRANT SELECT, INSERT ON TABLE "public"."ai_usage_records" TO "fleetos_app";

ALTER TABLE "public"."ai_usage_records" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."ai_usage_records" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "rls_tenant_isolation_ai_usage_records" ON "public"."ai_usage_records";
CREATE POLICY "rls_tenant_isolation_ai_usage_records"
  ON "public"."ai_usage_records"
  AS PERMISSIVE
  FOR ALL
  TO "fleetos_app"
  USING ("organization_id" = "public"."fn_current_tenant_id"())
  WITH CHECK ("organization_id" = "public"."fn_current_tenant_id"());

-- Phase I-05: Tenant-scoped async report export jobs (FORCE RLS, fleetos_app only)
CREATE TABLE IF NOT EXISTS "public"."report_export_jobs" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "requested_by_id" UUID,
  "report_type" VARCHAR(64) NOT NULL,
  "format" VARCHAR(16) NOT NULL,
  "status" "ReportExportStatus" NOT NULL DEFAULT 'PENDING',
  "filters_json" JSONB,
  "storage_bucket" VARCHAR(120),
  "storage_key" VARCHAR(300),
  "row_count" INTEGER,
  "size_bytes" INTEGER,
  "error_message" VARCHAR(500),
  "expires_at" TIMESTAMPTZ(6),
  "completed_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "report_export_jobs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "report_export_jobs_org_created_idx"
  ON "public"."report_export_jobs"("organization_id", "created_at" DESC);

CREATE INDEX IF NOT EXISTS "report_export_jobs_org_status_idx"
  ON "public"."report_export_jobs"("organization_id", "status");

ALTER TABLE "public"."report_export_jobs"
  DROP CONSTRAINT IF EXISTS "report_export_jobs_organization_id_fkey",
  ADD CONSTRAINT "report_export_jobs_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

REVOKE ALL ON TABLE "public"."report_export_jobs" FROM PUBLIC, "fleetos_auth", "fleetos_auth_definer";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."report_export_jobs" TO "fleetos_app";

ALTER TABLE "public"."report_export_jobs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."report_export_jobs" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "rls_tenant_isolation_report_export_jobs" ON "public"."report_export_jobs";
CREATE POLICY "rls_tenant_isolation_report_export_jobs"
  ON "public"."report_export_jobs"
  AS PERMISSIVE
  FOR ALL
  TO "fleetos_app"
  USING ("organization_id" = "public"."fn_current_tenant_id"())
  WITH CHECK ("organization_id" = "public"."fn_current_tenant_id"());
