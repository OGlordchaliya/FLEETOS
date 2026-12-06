# FleetOS — Database Review

**Review Date:** 2026-12-06

## 1. Schema & Migrations (`apps/api/prisma`)

- **Schema:** `apps/api/prisma/schema.prisma` (26 models, 17 enums, UUID primary keys, composite tenant indexes, unique constraints, cascade/restrict FKs).
- **Migrations:**
  1. `20261205000001_init_security_foundation` — Users, Organizations, Roles, Permissions, RolePermissions, OrganizationMemberships, UserSessions, AuthTokens, AuditLogs.
  2. `20261205000002_core_fleet_modules` — Subscriptions, OrganizationInvitations, Vehicles, Drivers, VehicleAssignments, Routes, Trips, TripEvents, FuelRecords, MaintenanceSchedules, MaintenanceRecords, Documents, Alerts, Notifications.
  3. `20261205000003_gps_geofencing` — GpsProviders, IntegrationConfigs, GpsDevices, VehicleLocations, TelemetryEvents, Geofences, GeofenceVehicles, GeofenceEvents.
  4. `20261205000004_harden_fail_closed_rls` — Password-free `NOLOGIN` initialization of `fleetos_app` & `fleetos_auth_definer`, immutable `public.fn_current_tenant_id()`, `FORCE ROW LEVEL SECURITY` across all 24 initial tenant tables, complete removal of `COALESCE` / user-settable GUC bypasses, and 9 least-privilege `SECURITY DEFINER` boundary functions (`SET search_path = pg_catalog, public`).
  5. `20261205000005_gps_webhook_replay_protection` — Adds `webhook_receipts` (`(integration_config_id, replay_key)` unique index, `(organization_id, expires_at)` index) with `FORCE ROW LEVEL SECURITY` and strict tenant-only policy.
  6. `20261205000006_restrict_roles_and_validate_security_definer` — Creates dedicated restricted `NOLOGIN NOSUPERUSER NOBYPASSRLS` role `fleetos_auth`; grants `EXECUTE` on the 9 `SECURITY DEFINER` functions + minimal pre-tenant auth table access to `fleetos_auth` while leaving zero access to the 20 core fleet/telemetry tables; revokes all 9 `SECURITY DEFINER` `EXECUTE` grants, `auth_tokens` access, and global `DELETE`/`UPDATE`/`TRUNCATE` privileges from `fleetos_app`; pins `search_path = pg_catalog, public` on `fn_current_tenant_id()`; and enforces strict SQL validation (`NOT NULL` UUIDs, 64-char SHA-256 hex token checks, `p.integration_mode <> 'SIMULATOR'`, non-empty audit fields) inside all 9 functions.

## 2. Verification & Provisioning Status

- **Role Provisioning & Credential Rotation:** Migrations embed zero passwords. `infra/scripts/provision-db-roles.sh` and `.ps1` strip Prisma `?schema=` query parameters before invoking `psql` and safely bind distinct `>=16`-char `FLEETOS_APP_DB_PASSWORD` & `FLEETOS_AUTH_DB_PASSWORD` via `-v` to enable/rotate `LOGIN` credentials on `fleetos_app` and `fleetos_auth` (`NOSUPERUSER NOBYPASSRLS`).
- **CI PostgreSQL/PostGIS Verification:**
  - Run `47531384409` (`a416d13`) verified baseline `migrate deploy`, `seed.ts`, and initial RLS tests (`success`).
  - Run `47532646302` (`6cf0d97`, Job `145713045804`) verified migrations `0001`–`0005`, `prisma:seed`, and the expanded 25-table `tenant-rls.integration.spec.ts` (`success` across Steps 1–12).
  - Current Phase B hardening revision runs `migration 0006`, dual-role provisioning, and `7` integration tests in `tenant-rls.integration.spec.ts` upon push.
  - Locally on Windows (`docker`/`psql` absent), live DB commands are blocked by missing PostgreSQL/Docker binaries.
- **25-Table Runtime RLS & Role-Separation Suite (`apps/api/test/integration/tenant-rls.integration.spec.ts`, 7 tests):**
  1. Verifies `ENABLE/FORCE ROW LEVEL SECURITY` on all 25 tables & `fleetos_auth_definer` / `fleetos_auth` privilege denial on all 20 core fleet/telemetry tables + `fleetos_app` denial on `auth_tokens` and all 9 `SECURITY DEFINER` functions.
  2. Fails closed on missing & malformed tenant context across all 25 tables.
  3. Enforces Tenant A vs Tenant B `SELECT/UPDATE/DELETE/INSERT` isolation across all 25 tables.
  4. Proves `connection_limit=1` pooled GUC cleanup on commit.
  5. Blocks custom GUC spoofing & `SET ROLE fleetos_auth_definer`.
  6. Validates negative & edge-case checks across `SECURITY DEFINER` auth functions (`fleetos_auth`) + cross-tenant `fn_auth_switch_session_org` rejection + invalid hash rejection.
  7. Exercises real PostgreSQL `GpsService.ingestWebhook` transaction atomicity: verifies rolled-back `webhook_receipts` on failed ingestion (e.g. archived/unknown vehicle FK failure), retry recovery after rollback, persistent `P2002` replay rejection after committed delivery, and rejection of telemetry for archived vehicles.
- **PostGIS Spatial Columns (Phase C Next):** Geometry columns (`Point`, `LineString`, `Geometry`) and `USING GIST` spatial indexes are not yet added to migrations and await Phase C approval.
