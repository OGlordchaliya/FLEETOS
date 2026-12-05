# FleetOS — Database Review

**Review Date:** 2026-12-05

## 1. Schema & Migrations (`apps/api/prisma`)

- **Schema:** `apps/api/prisma/schema.prisma` (26 models, 17 enums, UUID primary keys, composite tenant indexes, unique constraints, cascade/restrict FKs).
- **Migrations:**
  1. `20261205000001_init_security_foundation` — Users, Organizations, Roles, Permissions, RolePermissions, OrganizationMemberships, UserSessions, AuthTokens, AuditLogs.
  2. `20261205000002_core_fleet_modules` — Subscriptions, OrganizationInvitations, Vehicles, Drivers, VehicleAssignments, Routes, Trips, TripEvents, FuelRecords, MaintenanceSchedules, MaintenanceRecords, Documents, Alerts, Notifications.
  3. `20261205000003_gps_geofencing` — GpsProviders, IntegrationConfigs, GpsDevices, VehicleLocations, TelemetryEvents, Geofences, GeofenceVehicles, GeofenceEvents.
  4. `20261205000004_harden_fail_closed_rls` — Password-free role provisioning (`fleetos_app`, `fleetos_auth_definer`), immutable `public.fn_current_tenant_id()`, `FORCE ROW LEVEL SECURITY` across all 24 initial tenant tables, elimination of fail-open `COALESCE` / user-settable GUC bypasses, and 9 least-privilege `SECURITY DEFINER` auth/bootstrap functions (`SET search_path = pg_catalog, public`).
  5. `20261205000005_gps_webhook_replay_protection` — Adds tenant-scoped `webhook_receipts` table (`(integration_config_id, replay_key)` unique constraint, `(organization_id, expires_at)` index) with `FORCE ROW LEVEL SECURITY` and strict tenant-only policy.

## 2. Database Verification Status

- **Schema Validation & Prisma Client Generation:** **PASS** (`prisma validate`, `prisma generate` exit `0` after adding `WebhookReceipt`).
- **Role Provisioning Security:** Migrations contain **zero hardcoded passwords**; `infra/scripts/provision-db-roles.sh` and `.ps1` bind `FLEETOS_APP_DB_PASSWORD` via `psql -v app_password=...`.
- **PostgreSQL Live RLS Integration (`apps/api/test/integration/tenant-rls.integration.spec.ts`):** Covers all 25 RLS tables, missing & malformed (`'not-a-valid-uuid'`) tenant context failure, custom GUC & `SET ROLE` spoofing denial, read/insert/update/delete cross-tenant isolation, `connection_limit=1` pool cleanup, and `SECURITY DEFINER` constraints. **NOT EXECUTED locally** (`docker` / `psql` absent on Windows host; wired into `.github/workflows/ci.yml` against `postgis/postgis:16-3.4`).
- **PostGIS Spatial Columns & Indexes (Phase C):** Not yet added (`CREATE EXTENSION IF NOT EXISTS postgis` in `infra/docker/postgres-init.sql` only; table geometry columns + GiST indexes pending Phase C).
