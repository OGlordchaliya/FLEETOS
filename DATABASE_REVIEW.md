# FleetOS — Database Review

**Review Date:** 2026-12-05

## 1. Inspected Schema & Migrations

- **Schema:** `apps/api/prisma/schema.prisma` (25 models, 17 enums, UUID primary keys, composite tenant indexes, unique constraints, cascade/restrict FKs).
- **Migrations:**
  1. `20261205000001_init_security_foundation` — Users, Organizations, Roles, Permissions, RolePermissions, OrganizationMemberships, UserSessions, AuthTokens, AuditLogs.
  2. `20261205000002_core_fleet_modules` — Subscriptions, OrganizationInvitations, Vehicles, Drivers, VehicleAssignments, Routes, Trips, TripEvents, FuelRecords, MaintenanceSchedules, MaintenanceRecords, Documents, Alerts, Notifications.
  3. `20261205000003_gps_geofencing` — GpsProviders, IntegrationConfigs, GpsDevices, VehicleLocations, TelemetryEvents, Geofences, GeofenceVehicles, GeofenceEvents.
  4. `20261205000004_harden_fail_closed_rls` — Non-superuser `fleetos_app` (`NOSUPERUSER NOBYPASSRLS`), `FORCE ROW LEVEL SECURITY`, fail-closed UUID-cast RLS policies across all 19 fleet/telemetry tables, and narrow `app.system_auth_context = 'fleetos_auth_lookup'` policies on the 5 pre-tenant identity/config tables.

## 2. Verified Gaps & Remediation Status

1. **RLS Fail-Open & Missing `FORCE ROW LEVEL SECURITY` (Phase B — Code/SQL Implemented, Live DB Run Pending):** Replaced in `20261205000004_harden_fail_closed_rls`, backed by `PrismaService.runInSystemAuthTransaction` and `apps/api/test/integration/tenant-rls.integration.spec.ts` (wired into `.github/workflows/ci.yml` against `postgis/postgis:16-3.4`).
2. **PostGIS Not Yet Enabled in Migrations (Phase C):** Neither `CREATE EXTENSION IF NOT EXISTS postgis;` nor `geometry(Point, 4326)` (`vehicle_locations`, `telemetry_events`), `geometry(LineString, 4326)` (`trips`), `geometry(Geometry, 4326)` (`geofences`), nor `USING GIST` spatial indexes exist in SQL migrations yet.
3. **Runtime Verification Blocked Locally:** `prisma validate` and `prisma generate` pass, but `prisma migrate deploy`, `prisma:seed`, and `test:rls` have NOT executed locally because PostgreSQL/Docker are absent on this Windows host.
