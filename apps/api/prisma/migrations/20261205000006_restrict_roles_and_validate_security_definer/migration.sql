-- FleetOS Phase B Hardening: Separate Restricted Auth Role (fleetos_auth), Tighten fleetos_app Least-Privilege,
-- and Enforce Strict Input Validation Inside SECURITY DEFINER Functions

-- 1. Create dedicated restricted authentication/bootstrap role (NOLOGIN until provisioned by infra/CI).
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fleetos_auth') THEN
    CREATE ROLE "fleetos_auth" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  ELSE
    ALTER ROLE "fleetos_auth" NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END $$;

-- 2. Revoke excessive privileges from tenant runtime role fleetos_app:
--    - Cannot execute pre-tenant auth/bootstrap SECURITY DEFINER functions directly.
--    - Cannot read or write auth_tokens (password reset / verification hashes belong solely to fleetos_auth).
--    - Cannot DELETE users, organizations, roles, permissions, role_permissions, or gps_providers.
--    - Cannot INSERT/UPDATE global catalog tables permissions, role_permissions, gps_providers.
REVOKE ALL ON FUNCTION "public"."fn_auth_get_session_by_id"(UUID, UUID) FROM "fleetos_app", PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_find_session_by_refresh_hash"(TEXT) FROM "fleetos_app", PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_list_user_memberships"(UUID) FROM "fleetos_app", PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_revoke_session"(UUID, UUID) FROM "fleetos_app", PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_revoke_all_user_sessions"(UUID) FROM "fleetos_app", PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_switch_session_org"(UUID, UUID, UUID) FROM "fleetos_app", PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_auth_find_invitation_by_token_hash"(TEXT) FROM "fleetos_app", PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_gps_resolve_active_webhook_config"(UUID) FROM "fleetos_app", PUBLIC;
REVOKE ALL ON FUNCTION "public"."fn_audit_insert_system_log"(UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) FROM "fleetos_app", PUBLIC;

REVOKE ALL ON "auth_tokens" FROM "fleetos_app";
REVOKE DELETE ON "users", "organizations", "roles", "permissions", "role_permissions", "gps_providers" FROM "fleetos_app";
REVOKE INSERT, UPDATE ON "permissions", "role_permissions", "gps_providers" FROM "fleetos_app";
REVOKE UPDATE ON "roles" FROM "fleetos_app";
ALTER DEFAULT PRIVILEGES IN SCHEMA "public" REVOKE DELETE ON TABLES FROM "fleetos_app";

-- 3. Grant strictly scoped auth/ingress privileges to fleetos_auth.
--    CRITICAL: fleetos_auth has ZERO grants on all 20 core fleet & telemetry tables!
REVOKE ALL ON ALL TABLES IN SCHEMA "public" FROM "fleetos_auth";
GRANT USAGE ON SCHEMA "public" TO "fleetos_auth";
GRANT SELECT, INSERT, UPDATE ON "users", "auth_tokens" TO "fleetos_auth";
GRANT SELECT ON "organizations", "roles", "permissions", "role_permissions", "gps_providers" TO "fleetos_auth";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA "public" TO "fleetos_auth";

-- Pin search_path on fn_current_tenant_id as well
ALTER FUNCTION "public"."fn_current_tenant_id"() SET search_path = pg_catalog, public;

-- 4. Tighten SQL-level input validation inside all 9 SECURITY DEFINER functions (owned by fleetos_auth_definer).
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
  WHERE "p_session_id" IS NOT NULL
    AND "p_user_id" IS NOT NULL
    AND s."id" = "p_session_id"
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
  WHERE "p_refresh_token_hash" IS NOT NULL
    AND length("p_refresh_token_hash") = 64
    AND "p_refresh_token_hash" ~ '^[0-9a-f]{64}$'
    AND s."refresh_token_hash" = "p_refresh_token_hash"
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
  WHERE "p_user_id" IS NOT NULL
    AND m."user_id" = "p_user_id"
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
    WHERE "p_session_id" IS NOT NULL
      AND "p_user_id" IS NOT NULL
      AND "id" = "p_session_id"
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
LANGUAGE PLPGSQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  revoked_count INTEGER;
BEGIN
  IF "p_user_id" IS NULL THEN
    RAISE EXCEPTION 'p_user_id cannot be NULL in fn_auth_revoke_all_user_sessions';
  END IF;

  UPDATE "public"."user_sessions"
  SET "revoked_at" = NOW(), "updated_at" = NOW()
  WHERE "user_id" = "p_user_id"
    AND "revoked_at" IS NULL;

  GET DIAGNOSTICS revoked_count = ROW_COUNT;
  RETURN revoked_count;
END;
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
  IF "p_session_id" IS NULL OR "p_user_id" IS NULL OR "p_target_organization_id" IS NULL THEN
    RETURN FALSE;
  END IF;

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
  WHERE "p_token_hash" IS NOT NULL
    AND length("p_token_hash") = 64
    AND "p_token_hash" ~ '^[0-9a-f]{64}$'
    AND i."token_hash" = "p_token_hash"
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
  WHERE "p_config_id" IS NOT NULL
    AND c."id" = "p_config_id"
    AND c."status" = 'ACTIVE'
    AND p."is_active" = TRUE
    AND p."integration_mode" <> 'SIMULATOR'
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
  IF NULLIF(trim(COALESCE("p_action", '')), '') IS NULL THEN
    RAISE EXCEPTION 'p_action must be non-empty in fn_audit_insert_system_log';
  END IF;
  IF NULLIF(trim(COALESCE("p_resource_type", '')), '') IS NULL THEN
    RAISE EXCEPTION 'p_resource_type must be non-empty in fn_audit_insert_system_log';
  END IF;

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
    LEFT(trim("p_action"), 120),
    LEFT(trim("p_resource_type"), 80),
    CASE WHEN "p_resource_id" IS NULL THEN NULL ELSE LEFT("p_resource_id", 120) END,
    "p_metadata_json",
    CASE WHEN "p_ip_address" IS NULL THEN NULL ELSE LEFT("p_ip_address", 64) END,
    CASE WHEN "p_user_agent" IS NULL THEN NULL ELSE LEFT("p_user_agent", 512) END
  );
END;
$$;

-- Transfer ownership & restrict EXECUTE solely to restricted fleetos_auth role
ALTER FUNCTION "public"."fn_auth_get_session_by_id"(UUID, UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_find_session_by_refresh_hash"(TEXT) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_list_user_memberships"(UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_revoke_session"(UUID, UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_revoke_all_user_sessions"(UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_switch_session_org"(UUID, UUID, UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_auth_find_invitation_by_token_hash"(TEXT) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_gps_resolve_active_webhook_config"(UUID) OWNER TO "fleetos_auth_definer";
ALTER FUNCTION "public"."fn_audit_insert_system_log"(UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) OWNER TO "fleetos_auth_definer";

REVOKE ALL ON FUNCTION "public"."fn_auth_get_session_by_id"(UUID, UUID) FROM PUBLIC, "fleetos_app";
REVOKE ALL ON FUNCTION "public"."fn_auth_find_session_by_refresh_hash"(TEXT) FROM PUBLIC, "fleetos_app";
REVOKE ALL ON FUNCTION "public"."fn_auth_list_user_memberships"(UUID) FROM PUBLIC, "fleetos_app";
REVOKE ALL ON FUNCTION "public"."fn_auth_revoke_session"(UUID, UUID) FROM PUBLIC, "fleetos_app";
REVOKE ALL ON FUNCTION "public"."fn_auth_revoke_all_user_sessions"(UUID) FROM PUBLIC, "fleetos_app";
REVOKE ALL ON FUNCTION "public"."fn_auth_switch_session_org"(UUID, UUID, UUID) FROM PUBLIC, "fleetos_app";
REVOKE ALL ON FUNCTION "public"."fn_auth_find_invitation_by_token_hash"(TEXT) FROM PUBLIC, "fleetos_app";
REVOKE ALL ON FUNCTION "public"."fn_gps_resolve_active_webhook_config"(UUID) FROM PUBLIC, "fleetos_app";
REVOKE ALL ON FUNCTION "public"."fn_audit_insert_system_log"(UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) FROM PUBLIC, "fleetos_app";

GRANT EXECUTE ON FUNCTION "public"."fn_auth_get_session_by_id"(UUID, UUID) TO "fleetos_auth";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_find_session_by_refresh_hash"(TEXT) TO "fleetos_auth";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_list_user_memberships"(UUID) TO "fleetos_auth";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_revoke_session"(UUID, UUID) TO "fleetos_auth";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_revoke_all_user_sessions"(UUID) TO "fleetos_auth";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_switch_session_org"(UUID, UUID, UUID) TO "fleetos_auth";
GRANT EXECUTE ON FUNCTION "public"."fn_auth_find_invitation_by_token_hash"(TEXT) TO "fleetos_auth";
GRANT EXECUTE ON FUNCTION "public"."fn_gps_resolve_active_webhook_config"(UUID) TO "fleetos_auth";
GRANT EXECUTE ON FUNCTION "public"."fn_audit_insert_system_log"(UUID, TEXT, TEXT, TEXT, JSONB, TEXT, TEXT) TO "fleetos_auth";
