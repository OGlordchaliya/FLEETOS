-- FleetOS Phase B: Fail-Closed PostgreSQL Row-Level Security (RLS), FORCE RLS, and Non-Superuser App Role

-- 1. Create non-superuser application role (NOSUPERUSER NOBYPASSRLS) so RLS is strictly enforced.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleetos_app') THEN
    CREATE ROLE "fleetos_app" LOGIN PASSWORD 'fleetos_app_dev_only_change_me' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

GRANT USAGE ON SCHEMA "public" TO "fleetos_app";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "fleetos_app";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "public" TO "fleetos_app";
ALTER DEFAULT PRIVILEGES IN SCHEMA "public" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "fleetos_app";
ALTER DEFAULT PRIVILEGES IN SCHEMA "public" GRANT USAGE, SELECT ON SEQUENCES TO "fleetos_app";

-- 2. Strict fail-closed RLS on all 19 core fleet & telemetry tables (zero bypass permitted).
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'subscriptions',
    'vehicles',
    'drivers',
    'vehicle_assignments',
    'routes',
    'trips',
    'trip_events',
    'fuel_records',
    'maintenance_schedules',
    'maintenance_records',
    'documents',
    'alerts',
    'notifications',
    'gps_devices',
    'vehicle_locations',
    'telemetry_events',
    'geofences',
    'geofence_vehicles',
    'geofence_events'
  ]
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', 'tenant_isolation_' || tbl, tbl);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (organization_id = NULLIF(current_setting(''app.current_organization_id'', true), '''')::uuid) WITH CHECK (organization_id = NULLIF(current_setting(''app.current_organization_id'', true), '''')::uuid)',
      'tenant_isolation_' || tbl,
      tbl
    );
  END LOOP;
END $$;

-- 3. Fail-closed RLS on pre-tenant identity/config tables:
-- Missing app.current_organization_id denies access UNLESS transaction explicitly sets narrow app.system_auth_context = 'fleetos_auth_lookup'.
DROP POLICY IF EXISTS "tenant_isolation_organization_memberships" ON "organization_memberships";
ALTER TABLE "organization_memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organization_memberships" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_organization_memberships" ON "organization_memberships"
  USING (
    current_setting('app.system_auth_context', true) = 'fleetos_auth_lookup'
    OR "organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.system_auth_context', true) = 'fleetos_auth_lookup'
    OR "organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
  );

DROP POLICY IF EXISTS "tenant_isolation_user_sessions" ON "user_sessions";
ALTER TABLE "user_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_user_sessions" ON "user_sessions"
  USING (
    current_setting('app.system_auth_context', true) = 'fleetos_auth_lookup'
    OR "active_organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.system_auth_context', true) = 'fleetos_auth_lookup'
    OR "active_organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
  );

DROP POLICY IF EXISTS "tenant_isolation_organization_invitations" ON "organization_invitations";
ALTER TABLE "organization_invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organization_invitations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_organization_invitations" ON "organization_invitations"
  USING (
    current_setting('app.system_auth_context', true) = 'fleetos_auth_lookup'
    OR "organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.system_auth_context', true) = 'fleetos_auth_lookup'
    OR "organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
  );

DROP POLICY IF EXISTS "tenant_isolation_integration_configs" ON "integration_configs";
ALTER TABLE "integration_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_configs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_integration_configs" ON "integration_configs"
  USING (
    current_setting('app.system_auth_context', true) = 'fleetos_auth_lookup'
    OR "organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
  )
  WITH CHECK (
    current_setting('app.system_auth_context', true) = 'fleetos_auth_lookup'
    OR "organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
  );

DROP POLICY IF EXISTS "tenant_isolation_audit_logs" ON "audit_logs";
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_audit_logs" ON "audit_logs"
  USING (
    "organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
  )
  WITH CHECK (
    "organization_id" = NULLIF(current_setting('app.current_organization_id', true), '')::uuid
    OR (
      "organization_id" IS NULL
      AND current_setting('app.system_auth_context', true) = 'fleetos_auth_lookup'
    )
  );
