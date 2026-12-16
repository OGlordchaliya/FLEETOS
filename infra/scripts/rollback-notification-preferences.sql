-- Rollback for migration 20261216000001_notification_preferences
DROP POLICY IF EXISTS "rls_tenant_isolation_notification_preferences" ON "public"."notification_preferences";
DROP TABLE IF EXISTS "public"."notification_preferences";
