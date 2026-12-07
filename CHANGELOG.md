# Changelog

All notable changes to FleetOS will be documented in this file.

## [0.8.0-phaseC] - 2026-12-07
### Added / Fixed
- Completed Phase C (`C-01`–`C-18`) MapLibre GL JS replacement, PostGIS spatial schema (`migration 20261207000001_postgis_spatial_infrastructure`), 5 `GiST` indexes, tenant-safe spatial viewport/nearby/geofence queries, and PostGIS geofencing (`PATCH /geofences/:id`, `ST_Covers` / `ST_DWithin` + `FOR UPDATE`).
- Resolved Next.js 15 MapLibre worker bundling via `sync-maplibre-worker.mjs` + `setWorkerUrl`, stabilized Socket.IO lifecycle across viewport updates & auth expiry (`C-14`), added deterministic viewport membership reconciliation + debounced/coalesced metadata refresh + cross-tenant guards (`C-15`), removed React state updater side effects (`C-16`), added reproducible headless browser WebGL smoke (`apps/web/scripts/smoke-maplibre-browser.mjs`, `npm run smoke:maplibre`, `C-17`), and reconciled project documentation (`C-18`).
- Verified locally (`71` Vitest + `smoke:maplibre` live OSM & `--local-tiles`) and in GitHub Actions Run `47885274664` (`4d74f36`).

## [0.7.0-phaseB] - 2026-12-07
### Fixed
- Completed Phase B (`B-01`–`B-12`): fail-closed `FORCE RLS` across 25 tenant tables, separated `fleetos_app` vs `fleetos_auth` with SQL-validated `SECURITY DEFINER` boundary (`migration 0006`), externalized secrets/provisioning (`infra/scripts/provision-db-roles.*`), raw-body HMAC webhooks, atomic `webhook_receipts` transaction rollback, and ephemeral CI secret rotation (verified in CI Run `47751458291`).

## [0.6.0-phase7-9] - 2026-12-05
### Added
- Implemented Expo mobile application (`apps/mobile`) with `expo-secure-store` token rotation, MFA login, dashboard summary, vehicles, live tracking, trips status updates, alerts, and settings.
- Added multi-stage non-root Dockerfiles (`apps/api/Dockerfile`, `apps/web/Dockerfile`), checksum-verified backup/restore scripts (`infra/scripts/*`), and `.github/workflows/ci.yml` with PostGIS migration verification.
- Updated `DEPLOYMENT_GUIDE.md`, `PRODUCTION_READINESS.md`, and `TESTING_REPORT.md`.

## [0.5.0-phase6] - 2026-12-05
### Added
- Implemented `ReportsModule` (7 report types + RFC 4180 formula-injection-safe CSV export) and `AiModule` (RBAC-scoped query tools without raw SQL or unconfirmed mutations) with Vitest security tests (`42` total passing tests).
- Implemented FleetOS Web UI design system, `AuthProvider` with automatic HTTP-only refresh rotation, `AppShell` with all 17 navigation sections, `FleetMapPanel`, Socket.IO live tracking, `/login`, `/register`, and all 17 connected Next.js App Router pages (`22/22` Next.js build routes passing).

## [0.4.0-phase5] - 2026-12-05
### Added
- Extended Prisma schema & RLS migration (`20261205000003_gps_geofencing`) with `GpsProvider`, `IntegrationConfig`, `GpsDevice`, `VehicleLocation`, `TelemetryEvent`, `Geofence`, `GeofenceVehicle`, and `GeofenceEvent`.
- Implemented `GpsAdapterRegistry` (`SIMULATOR`, `GENERIC_WEBHOOK`), `TelemetryProcessorService` (coordinate/speed/timestamp validation, deduplication, out-of-order guard, speed threshold alerts), `TelemetryGateway` (`/telemetry` Socket.IO with JWT & strict `org:<id>` isolation), and 10-step onboarding + live/history APIs.
- Implemented `GeofencesModule` with circular/polygonal spatial evaluation and anti-flap `ENTER`/`EXIT` transition tracking.
- Added 3 GPS/Geofencing Vitest suites (`40` total passing tests).

## [0.3.0-phase3-4] - 2026-12-05
### Added
- Upgraded `argon2` to `^0.43.1`, added single-use email verification & password reset flows, organization invitations, and subscription `EntitlementService` (`FREE_TRIAL`..`ENTERPRISE` backend quota enforcement).
- Extended Prisma schema & SQL migration (`20261205000002_core_fleet_modules`) with PostgreSQL RLS policies for `Subscription`, `OrganizationInvitation`, `Vehicle`, `Driver`, `VehicleAssignment`, `Route`, `Trip`, `TripEvent`, `FuelRecord`, `MaintenanceSchedule`, `MaintenanceRecord`, `Document`, `Alert`, and `Notification`.
- Implemented REST v1 modules for `Vehicles`, `Drivers` (with `DRIVERS_PII_READ` redaction), `Trips & Routes` (state-machine validated), `Fuel`, `Maintenance`, `Documents` (MIME/size validated), `Alerts` (deduplicated), and `Dashboard` DB aggregates.
- Added 4 fleet module test suites (`30` total passing Vitest tests).

## [0.2.0-phase2] - 2026-12-05
### Added
- Expanded `@fleetos/shared-types` with 10-role RBAC matrix (`PermissionCode`, `ROLE_PERMISSIONS`), `AuthContext`, `TenantContext`, discriminated union `ApiResult<T>`, and typed auth/audit DTO contracts.
- Implemented Prisma PostgreSQL schema (`User`, `Organization`, `Role`, `Permission`, `RolePermission`, `OrganizationMembership`, `UserSession`, `AuthToken`, `AuditLog`), initial SQL migration with PostgreSQL RLS policies, RBAC seed script, and `PrismaService.runInTenantTransaction`.
- Implemented Argon2id `PasswordService`, AES-256-GCM + RFC 6238 TOTP `EncryptionService`, `AllExceptionsFilter`, global `ThrottlerGuard`, `JwtAuthGuard`, `TenantContextGuard`, `PermissionsGuard`, `AuditService`, `AuthModule`, `OrganizationsModule`, and `/api/v1/health/ready`.
- Added 6 Vitest security/unit test suites (21 total passing tests across `apps/api`).

## [0.1.0-phase1] - 2026-12-02
### Added
- Initialized FleetOS documentation suite (`README.md`, `PROJECT_PLAN.md`, `ARCHITECTURE.md`, `DATABASE_SCHEMA.md`, `SECURITY.md`, `GPS_INTEGRATION.md`, `API_DOCUMENTATION.md`, `DEPLOYMENT.md`, `TESTING.md`, `TODO.md`).
- Scaffolded Phase 1 monorepo foundation, workspace configurations, `.env.example`, and `docker-compose.yml`.
