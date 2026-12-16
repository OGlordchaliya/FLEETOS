-- Phase K-02: Per-user notification channel preferences (strict FORCE RLS, fleetos_app only)
-- Rollback: infra/scripts/rollback-notification-preferences.sql

CREATE TABLE IF NOT EXISTS "public"."notification_preferences" (
  "id" UUID NOT NULL,
  "organization_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "in_app_enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "email_enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "push_enabled" BOOLEAN NOT NULL DEFAULT FALSE,
  "min_priority" "AlertPriority" NOT NULL DEFAULT 'MEDIUM',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notification_preferences_org_user_key" UNIQUE ("organization_id", "user_id")
);

CREATE INDEX IF NOT EXISTS "notification_preferences_org_user_idx"
  ON "public"."notification_preferences"("organization_id", "user_id");

ALTER TABLE "public"."notification_preferences"
  DROP CONSTRAINT IF EXISTS "notification_preferences_organization_id_fkey",
  ADD CONSTRAINT "notification_preferences_organization_id_fkey"
    FOREIGN KEY ("organization_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "public"."notification_preferences"
  DROP CONSTRAINT IF EXISTS "notification_preferences_user_id_fkey",
  ADD CONSTRAINT "notification_preferences_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

REVOKE ALL ON TABLE "public"."notification_preferences" FROM PUBLIC, "fleetos_auth", "fleetos_auth_definer";
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE "public"."notification_preferences" TO "fleetos_app";

ALTER TABLE "public"."notification_preferences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "public"."notification_preferences" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "rls_tenant_isolation_notification_preferences" ON "public"."notification_preferences";
CREATE POLICY "rls_tenant_isolation_notification_preferences"
  ON "public"."notification_preferences"
  AS PERMISSIVE
  FOR ALL
  TO "fleetos_app"
  USING ("organization_id" = "public"."fn_current_tenant_id"())
  WITH CHECK ("organization_id" = "public"."fn_current_tenant_id"());
