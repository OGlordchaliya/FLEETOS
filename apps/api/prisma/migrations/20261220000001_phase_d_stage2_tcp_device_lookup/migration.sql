-- Phase D Stage 2 Remediation (D-06): Narrow pre-tenant SECURITY DEFINER lookup for TCP IMEI handshake.
-- Returns ONLY non-secret device metadata for active THIRD_PARTY_HARDWARE integrations in non-suspended orgs.
-- Never returns credentials, tokens, or secrets. Fails closed if >1 active device shares an IMEI (caller checks count === 1).
-- Grant column-level SELECT ONLY to NOLOGIN owner `fleetos_auth_definer` (matching `integration_configs` pattern in 0004).
GRANT SELECT ("id", "organization_id", "integration_config_id", "vehicle_id", "device_identifier", "imei_or_serial")
  ON TABLE "public"."gps_devices" TO "fleetos_auth_definer";

DROP POLICY IF EXISTS "tcp_imei_lookup_auth_definer_select" ON "public"."gps_devices";
CREATE POLICY "tcp_imei_lookup_auth_definer_select"
  ON "public"."gps_devices"
  AS PERMISSIVE
  FOR SELECT
  TO "fleetos_auth_definer"
  USING (true);

CREATE OR REPLACE FUNCTION "public"."fn_gps_resolve_tcp_device_by_imei"(
  "p_imei" TEXT
)
RETURNS TABLE (
  "id" UUID,
  "organization_id" UUID,
  "integration_config_id" UUID,
  "vehicle_id" UUID,
  "device_identifier" VARCHAR(120),
  "imei_or_serial" VARCHAR(80),
  "integration_status" VARCHAR(40),
  "integration_mode" "GpsIntegrationMode",
  "organization_status" "OrganizationStatus"
)
LANGUAGE SQL
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
  SELECT
    g."id",
    g."organization_id",
    g."integration_config_id",
    g."vehicle_id",
    g."device_identifier",
    g."imei_or_serial",
    ic."status" AS "integration_status",
    gp."integration_mode",
    o."status" AS "organization_status"
  FROM "public"."gps_devices" g
  INNER JOIN "public"."integration_configs" ic ON ic."id" = g."integration_config_id"
  INNER JOIN "public"."gps_providers" gp ON gp."id" = ic."provider_id"
  INNER JOIN "public"."organizations" o ON o."id" = g."organization_id"
  WHERE p_imei ~ '^[0-9]{15}$'
    AND (g."imei_or_serial" = p_imei OR g."device_identifier" = p_imei)
    AND o."status" <> 'SUSPENDED'
    AND ic."status" = 'ACTIVE'
    AND gp."integration_mode" = 'THIRD_PARTY_HARDWARE'
  LIMIT 2;
$$;

ALTER FUNCTION "public"."fn_gps_resolve_tcp_device_by_imei"(TEXT) OWNER TO "fleetos_auth_definer";
REVOKE ALL ON FUNCTION "public"."fn_gps_resolve_tcp_device_by_imei"(TEXT) FROM PUBLIC, "fleetos_app";
GRANT EXECUTE ON FUNCTION "public"."fn_gps_resolve_tcp_device_by_imei"(TEXT) TO "fleetos_auth";
