# FleetOS — Database Review

**Review Date:** 2026-12-05

## 1. Schema & Migrations (`apps/api/prisma`)

- **Schema:** `apps/api/prisma/schema.prisma` (26 models, 17 enums, UUID primary keys, composite tenant indexes, unique constraints, cascade/restrict FKs).
- **Migrations:**
  1. `20261205000001_init_security_foundation` — Users, Organizations, Roles, Permissions, RolePermissions, OrganizationMemberships, UserSessions, AuthTokens, AuditLogs.
  2. `20261205000002_core_fleet_modules` — Subscriptions, OrganizationInvitations, Vehicles, Drivers, VehicleAssignments, Routes, Trips, TripEvents, FuelRecords, MaintenanceSchedules, MaintenanceRecords, Documents, Alerts, Notifications.
  3. `20261205000003_gps_geofencing` — GpsProviders, IntegrationConfigs, GpsDevices, VehicleLocations, TelemetryEvents, Geofences, GeofenceVehicles, GeofenceEvents.
  4. `20261205000004_harden_fail_closed_rls` — Password-free `NOLOGIN` initialization of `fleetos_app` & `fleetos_auth_definer`, immutable `public.fn_current_tenant_id()`, `FORCE ROW LEVEL SECURITY` across all 24 initial tenant tables, complete removal of `COALESCE` / user-settable GUC bypasses, and 9 least-privilege `SECURITY DEFINER` boundary functions (`SET search_path = pg_catalog, public`).
  5. `20261205000005_gps_webhook_replay_protection` — Adds `webhook_receipts` (`(integration_config_id, replay_key)` unique index, `(organization_id, expires_at)` index) with `FORCE ROW LEVEL SECURITY` and strict tenant-only policy.

## 2. Verification & Provisioning Status

- **Role Provisioning & Credential Rotation:** Migrations embed zero passwords. `infra/scripts/provision-db-roles.sh` and `.ps1` strip Prisma `?schema=` query parameters before invoking `psql` and safely bind `FLEETOS_APP_DB_PASSWORD` via `-v app_password=...` to enable/rotate `LOGIN` credentials on `fleetos_app` (`NOSUPERUSER NOBYPASSRLS`).
- **CI PostgreSQL/PostGIS Verification:** GitHub Actions (`postgis/postgis:16-3.4`) verified `prisma validate`, `prisma generate`, `prisma migrate deploy` (all 5 migrations), `prisma:seed` (after fixing ESM `seed.ts`), `provision-db-roles.sh`, and `test:rls` (`fleetos_app` non-superuser RLS execution). Locally on Windows (`docker`/`psql` absent), live DB commands are blocked by missing local PostgreSQL/Docker binaries.
- **25-Table Runtime RLS Suite (`apps/api/test/integration/tenant-rls.integration.spec.ts`):** Tests `ENABLE/FORCE ROW LEVEL SECURITY`, `fleetos_auth_definer` privilege denial on all 20 core fleet tables, missing/malformed tenant context fail-closed reads/writes across all 25 tables, Tenant A vs Tenant B `SELECT/UPDATE/DELETE/INSERT` isolation across all 25 tables, `connection_limit=1` pooled connection GUC cleanup, custom GUC spoofing failure, `SET ROLE` rejection, and negative `SECURITY DEFINER` auth boundary calls.
- **PostGIS Spatial Columns (Phase C Next):** Geometry columns (`Point`, `LineString`, `Geometry`) and `USING GIST` spatial indexes are not yet added to migrations and await Phase C approval.
