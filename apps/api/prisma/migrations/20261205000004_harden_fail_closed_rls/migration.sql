-- FleetOS Phase B: Fail-Closed PostgreSQL RLS, Non-Superuser App Role & SECURITY DEFINER Auth Boundary
-- NOTE: No database passwords are ever embedded in migrations.
-- Environment provisioning (infra/scripts/provision-db-roles.sh) grants LOGIN + secret password to fleetos_app.

-- 1. Provision roles without hardcoded credentials:
--    - fleetos_app: runtime application role (NOSUPERUSER NOBYPASSRLS, login provisioned per environment)
--    - fleetos_auth_definer: internal NOLOGIN owner of narrow SECURITY DEFINER auth/bootstrap functions
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleetos_app') THEN
    CREATE ROLE "fleetos_app" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  ELSE
    ALTER ROLE "fleetos_app" NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleetos_auth_definer') THEN
    CREATE ROLE "fleetos_auth_definer" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  ELSE
    ALTER ROLE "fleetos_auth_definer" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

GRANT USAGE ON SCHEMA "public" TO "fleetos_app";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA "public" TO "fleetos_app";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "public" TO "fleetos_app";
ALTER DEFAULT PRIVILEGES IN SCHEMA "public" GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "fleetos_app";
ALTER DEFAULT PRIVILEGES IN SCHEMA "public" GRANT USAGE, SELECT ON SEQUENCES TO "fleetos_app";

-- Least-privilege table grants ONLY for auth/bootstrap tables to fleetos_auth_definer.
-- Zero grants on vehicles, drivers, trips, fuel, maintenance, documents, telemetry, or geofences!
REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM "fleetos_auth_definer";
GRANT USAGE ON SCHEMA "public" TO "fleetos_auth_definer";
GRANT SELECT ON
  "users",
  "organizations",
  "roles",
  "permissions",
  "role_permissions",
  "organization_memberships",
  "user_sessions",
  "organization_invitations",
  "integration_configs",
  "gps_providers"
TO "fleetos_auth_definer";
GRANT UPDATE ("revoked_at", "active_organization_id", "updated_at") ON "user_sessions" TO "fleetos_auth_definer";
GRANT INSERT ("organization_id", "actor_user_id", "action", "resource_type", "resource_id", "metadata_json", "ip_address", "user_agent") ON "audit_logs" TO "fleetos_auth_definer";

-- 2. Immutable helper returning current validated tenant UUID, or NULL if missing/malformed.
--    Ensures invalid strings like 'not-a-uuid' ALWAYS evaluate to NULL (fail closed).
CREATE OR REPLACE FUNCTION "public"."fn_current_tenant_id"()
RETURNS UUID
LANGUAGE SQL
STABLE
AS $$
  SELECT CASE
    WHEN current_setting('app.current_organization_id', true) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN current_setting('app.current_organization_id', true)::uuid
    ELSE NULL
  END;
$$;

REVOKE ALL ON FUNCTION "public"."fn_current_tenant_id"() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION "public"."fn_current_tenant_id"() TO "fleetos_app", "fleetos_auth_definer";

-- 3. Strict fail-closed RLS on all 19 core fleet & telemetry tables (zero bypass, zero custom GUC exception).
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
      'CREATE POLICY %I ON %I USING (organization_id = public.fn_current_tenant_id()) WITH CHECK (organization_id = public.fn_current_tenant_id())',
      'tenant_isolation_' || tbl,
      tbl
    );
  END LOOP;
END $$;

-- 4. Fail-closed RLS on pre-tenant identity/config/audit tables:
--    No user-settable GUC bypass exists anywhere! Cross-tenant lookup happens strictly inside
--    parameterized SECURITY DEFINER functions executing as NOLOGIN role fleetos_auth_definer.
DROP POLICY IF EXISTS "tenant_isolation_organization_memberships" ON "organization_memberships";
ALTER TABLE "organization_memberships" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organization_memberships" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_organization_memberships" ON "organization_memberships"
  USING (
    current_user = 'fleetos_auth_definer'
    OR "organization_id" = public.fn_current_tenant_id()
  )
  WITH CHECK (
    "organization_id" = public.fn_current_tenant_id()
  );

DROP POLICY IF EXISTS "tenant_isolation_user_sessions" ON "user_sessions";
ALTER TABLE "user_sessions" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "user_sessions" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_user_sessions" ON "user_sessions"
  USING (
    current_user = 'fleetos_auth_definer'
    OR "active_organization_id" = public.fn_current_tenant_id()
  )
  WITH CHECK (
    current_user = 'fleetos_auth_definer'
    OR "active_organization_id" = public.fn_current_tenant_id()
  );

DROP POLICY IF EXISTS "tenant_isolation_organization_invitations" ON "organization_invitations";
ALTER TABLE "organization_invitations" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "organization_invitations" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_organization_invitations" ON "organization_invitations"
  USING (
    current_user = 'fleetos_auth_definer'
    OR "organization_id" = public.fn_current_tenant_id()
  )
  WITH CHECK (
    "organization_id" = public.fn_current_tenant_id()
  );

DROP POLICY IF EXISTS "tenant_isolation_integration_configs" ON "integration_configs";
ALTER TABLE "integration_configs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "integration_configs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_integration_configs" ON "integration_configs"
  USING (
    current_user = 'fleetos_auth_definer'
    OR "organization_id" = public.fn_current_tenant_id()
  )
  WITH CHECK (
    "organization_id" = public.fn_current_tenant_id()
  );

DROP POLICY IF EXISTS "tenant_isolation_audit_logs" ON "audit_logs";
ALTER TABLE "audit_logs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "audit_logs" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation_audit_logs" ON "audit_logs"
  USING (
    "organization_id" = public.fn_current_tenant_id()
  )
  WITH CHECK (
    "organization_id" = public.fn_current_tenant_id()
    OR (current_user = 'fleetos_auth_definer' AND "organization_id" IS NULL)
  );

-- 5. Narrow, parameterized SECURITY DEFINER boundary functions (SET search_path pinned).
--    Every function enforces record-level constraints and never dumps full tables or tenant fleet records.

CREATE OR REPLACE FUNCTION "public"."fn_auth_get_session_by_id"(
  "p_session_id" UUID,
  "p_user_id" UUID
)
RETURNS TABLE (
  "id" UUID,
  "user_id" UUID,
  "active_organization_id" UUID,
  "expires_at" TIMESTAMPTZ,
  "revoked_at" TIMESTAMPTZ,
  "user_email" TEXT,
  "user_status" TEXT,
  "is_platform_super_admin" BOOLEAN
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s."id",
    s."user_id",
    s."active_organization_id",
    s."expires_at",
    s."revoked_at",
    u."email"::text,
    u."status"::text,
    u."is_platform_super_admin"
  FROM "public"."user_sessions" s
  INNER JOIN "public"."users" u ON u."id" = s."user_id"
  WHERE s."id" = "p_session_id"
    AND s."user_id" = "p_user_id"
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION "public"."fn_auth_find_session_by_refresh_hash"(
  "p_refresh_token_hash" TEXT
)
RETURNS TABLE (
  "id" UUID,
  "user_id" UUID,
  "active_organization_id" UUID,
  "expires_at" TIMESTAMPTZ,
  "revoked_at" TIMESTAMPTZ,
  "user_email" TEXT,
  "user_full_name" TEXT,
  "user_phone" TEXT,
  "user_mfa_enabled" BOOLEAN,
  "user_email_verified_at" TIMESTAMPTZ,
  "user_is_platform_super_admin" BOOLEAN,
  "user_status" TEXT,
  "org_name" TEXT,
  "org_slug" TEXT,
  "org_timezone" TEXT,
  "org_currency" TEXT,
  "org_distance_unit" TEXT
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    s."id",
    s."user_id",
    s."active_organization_id",
    s."expires_at",
    s."revoked_at",
    u."email"::text,
    u."full_name"::text,
    u."phone"::text,
    u."mfa_enabled",
    u."email_verified_at",
    u."is_platform_super_admin",
    u."status"::text,
    o."name"::text,
    o."slug"::text,
    o."timezone"::text,
    o."currency"::text,
    o."distance_unit"::text
  FROM "public"."user_sessions" s
  INNER JOIN "public"."users" u ON u."id" = s."user_id"
  INNER JOIN "public"."organizations" o ON o."id" = s."active_organization_id"
  WHERE s."refresh_token_hash" = "p_refresh_token_hash"
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION "public"."fn_auth_list_user_memberships"(
  "p_user_id" UUID
)
RETURNS TABLE (
  "organization_id" UUID,
  "organization_name" TEXT,
  "organization_slug" TEXT,
  "organization_timezone" TEXT,
  "organization_currency" TEXT,
  "organization_distance_unit" TEXT,
  "organization_status" TEXT,
  "role_code" TEXT,
  "permission_codes" TEXT[]
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    m."organization_id",
    o."name"::text,
    o."slug"::text,
    o."timezone"::text,
    o."currency"::text,
    o."distance_unit"::text,
    o."status"::text,
    r."code"::text,
    COALESCE(
      ARRAY_AGG(DISTINCT p."code"::text) FILTER (WHERE p."code" IS NOT NULL),
      ARRAY[]::text[]
    )
  FROM "public"."organization_memberships" m
  INNER JOIN "public"."organizations" o ON o."id" = m."organization_id"
  INNER JOIN "public"."roles" r ON r."id" = m."role_id"
  LEFT JOIN "public"."role_permissions" rp ON rp."role_id" = r."id"
  LEFT JOIN "public"."permissions" p ON p."id" = rp."permission_id"
  WHERE m."user_id" = "p_user_id"
    AND m."status" = 'ACTIVE'
  GROUP BY
    m."organization_id",
    o."name",
    o."slug",
    o."timezone",
    o."currency",
    o."distance_unit",
    o."status",
    r."code",
    m."joined_at"
  ORDER BY m."joined_at" ASC;
$$;

CREATE OR REPLACE FUNCTION "public"."fn_auth_revoke_session"(
  "p_session_id" UUID,
  "p_user_id" UUID
)
RETURNS INTEGER
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH updated AS (
    UPDATE "public"."user_sessions"
    SET "revoked_at" = NOW(), "updated_at" = NOW()
    WHERE "id" = "p_session_id"
      AND "user_id" = "p_user_id"
      AND "revoked_at" IS NULL
    RETURNING 1
  )
  SELECT COUNT(*)::integer FROM updated;
$$;

CREATE OR REPLACE FUNCTION "public"."fn_auth_revoke_all_user_sessions"(
  "p_user_id" UUID
)
RETURNS INTEGER
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  WITH updated AS (
    UPDATE "public"."user_sessions"
    SET "revoked_at" = NOW(), "updated_at" = NOW()
    WHERE "user_id" = "p_user_id"
      AND "revoked_at" IS NULL
    RETURNING 1
  )
  SELECT COUNT(*)::integer FROM updated;
$$;

CREATE OR REPLACE FUNCTION "public"."fn_auth_switch_session_org"(
  "p_session_id" UUID,
  "p_user_id" UUID,
  "p_target_organization_id" UUID
)
RETURNS BOOLEAN
LANGUAGE PLPGSQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  has_membership BOOLEAN;
  rows_updated INTEGER;
BEGIN
  SELECT EXISTS (
    SELECT 1
    FROM "public"."organization_memberships" m
    INNER JOIN "public"."organizations" o ON o."id" = m."organization_id"
    WHERE m."organization_id" = "p_target_organization_id"
      AND m."user_id" = "p_user_id"
      AND m."status" = 'ACTIVE'
      AND o."status" <> 'SUSPENDED'
  ) INTO has_membership;

  IF NOT has_membership THEN
    RETURN FALSE;
  END IF;

  UPDATE "public"."user_sessions"
  SET "active_organization_id" = "p_target_organization_id",
      "updated_at" = NOW()
  WHERE "id" = "p_session_id"
    AND "user_id" = "p_user_id"
    AND "revoked_at" IS NULL
    AND "expires_at" > NOW();

  GET DIAGNOSTICS rows_updated = ROW_COUNT;
  RETURN rows_updated = 1;
END;
$$;

CREATE OR REPLACE FUNCTION "public"."fn_auth_find_invitation_by_token_hash"(
  "p_token_hash" TEXT
)
RETURNS TABLE (
  "id" UUID,
  "organization_id" UUID,
  "email" TEXT,
  "role_id" UUID,
  "role_code" TEXT,
  "invited_by_id" UUID,
  "expires_at" TIMESTAMPTZ,
  "accepted_at" TIMESTAMPTZ
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    i."id",
    i."organization_id",
    i."email"::text,
    i."role_id",
    r."code"::text,
    i."invited_by_id",
    i."expires_at",
    i."accepted_at"
  FROM "public"."organization_invitations" i
  INNER JOIN "public"."roles" r ON r."id" = i."role_id"
  WHERE i."token_hash" = "p_token_hash"
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION "public"."fn_gps_resolve_active_webhook_config"(
  "p_config_id" UUID
)
RETURNS TABLE (
  "id" UUID,
  "organization_id" UUID,
  "status" TEXT,
  "credentials_encrypted" TEXT,
  "provider_code" TEXT,
  "provider_integration_mode" TEXT
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    c."id",
    c."organization_id",
    c."status"::text,
    c."credentials_encrypted",
    p."code"::text,
    p."integration_mode"::text
  FROM "public"."integration_configs" c
  INNER JOIN "public"."gps_providers" p ON p."id" = c."provider_id"
  WHERE c."id" = "p_config_id"
    AND c."status" = 'ACTIVE'
    AND p."is_active" = TRUE
  LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION "public"."fn_audit_insert_system_log"(
  "p_actor_user_id" UUID,
  "p_action" TEXT,
  "p_resource_type" TEXT,
  "p_resource_id" TEXT,
  "p_metadata_json" JSONB,
  "p_ip_address" TEXT,
  "p_user_agent" TEXT
)
RETURNS VOID
LANGUAGE PLPGSQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO "public"."audit_logs" (
    "organization_id",
    "actor_user_id",
    "action",
    "resource_type",
    "resource_id",
    "metadata_json",
    "ip_address",
    "user_agent"
  )
  VALUES (
    NULL,
    "p_actor_user_id",
    LEFT("p_action", 120),
    LEFT("p_resource_type", 80),
    CASE WHEN "p_resource_id" IS NULL THEN NULL ELSE LEFT("p_resource_id", 120) END,
    "p_metadata_json",
    CASE WHEN "p_ip_address" IS NULL THEN NULL ELSE LEFT("p_ip_address", 64) END,
    CASE WHEN "p_user_agent" IS NULL THEN NULL ELSE LEFT("p_user_agent", 512) END
  );
END;
$$;

ALTER FUNCTION "public"."fn_auth_get_session_by_id"(UUID, UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_find_session_by_refresh_hash"(TEXT) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_list_user_memberships"(UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_revoke_session"(UUID, UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_revoke_all_user_sessions"(UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_switch_session_org"(UUID, UUID, UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_find_invitation_by_token_hash"(TEXT) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_gps_resolve_active_webhook_config"(UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_audit_insert_system_log"(UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) OWNER TO "fleetos_auth_definer";

REVOKE ALL ON FUNCTION "public"."fn_auth_get_session_by_id"(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_find_session_by_refresh_hash"(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_list_user_memberships"(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_revoke_session"(UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_revoke_all_user_sessions"(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_switch_session_org"(UUID, UUID, UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_find_invitation_by_token_hash"(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_gps_resolve_active_webhook_config"(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_audit_insert_system_log"(UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION "public"."fn_auth_get_session_by_id"(UUID, UUID) TO "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_find_session_by_refresh_hash"(TEXT) TO "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_list_user_memberships"(UUID) TO "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_revoke_session"(UUID, UUID) TO "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_revoke_all_user_sessions"(UUID) TO "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_switch_session_org"(UUID, UUID, UUID) TO "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_find_invitation_by_token_hash"(TEXT) TO "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_gps_resolve_active_webhook_config"(UUID) TO "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_audit_insert_system_log"(UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) TO "fleetos_app";
