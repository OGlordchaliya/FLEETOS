# Changelog

All notable changes to FleetOS will be documented in this file.

## [0.9.0-phaseD-stage1] - 2026-12-09
### Added / Verified
- Completed **Phase D – Stage 1 (Infrastructure Foundation)** (`D-01`, `D-02`, `D-03`, `D-07` — CI Run `48241060281` on commit `544c264edc08c9233f1f7856cbce7bc945a251ed`, all 18 steps `success` on `postgis/postgis:16-3.4` + `redis:7-alpine`):
  - Installed `ioredis@^5.11.1`, `bullmq@^5.81.6`, and `@socket.io/redis-adapter@^8.3.0` in `@fleetos/api`; added strict queue/Redis runtime config validation with password redaction and `HealthService.getReadiness()` Redis checks.
  - Added Prisma migration `20261209000001_phase_d_stage1_telemetry_infra` + rollback SQL (`infra/scripts/rollback-phase-d-stage1.sql`) provisioning nullable canonical fields (`fuel_level_pct`, `sensors_json`, `ingest_protocol`), tenant-scoped `telemetry_dead_letters` (`FORCE RLS` across `26` tenant tables), and `fn_gps_list_active_organization_ids` (`fleetos_auth_definer` / `fleetos_auth` only).
  - Extended modular `GpsProviderAdapter` capability contracts and `@fleetos/shared-types` without inventing unverified OEM stubs (`D-04`, `D-05`, `D-06` remain `BLOCKED` pending external hardware protocol specs & credentials).
  - Implemented `TelemetryQueueService`, `TelemetryIngestWorker`, `MaintenanceSweeperWorker` (`D-03` offline alerts, `D-07` expired receipt purge inside per-tenant RLS transactions), webhook `QUEUE_DRIVER=bullmq` pre-commit receipt rollback protection, concurrent `P2002` idempotent ingestion handling, tenant dead-letter list/replay endpoints, `RedisIoAdapter` for `/telemetry`, and CI `redis:7-alpine` service integration tests.

## [0.8.4-phaseC-final-c19] - 2026-12-09
### Fixed / Verified
- Completed final `C-19` narrow correction and Phase C acceptance audit (`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`):
  - Removed global `retiredFloorMs` / `retiredTimestampFloorMs` watermarks and the auxiliary `activeVehicleIds` `Set` in `apps/web/src/lib/telemetry-state.ts`, ensuring per-vehicle timestamp ordering never suppresses earlier valid telemetry for unrelated or newly arriving vehicles while preserving pure-LRU `500`/`2,000` hard bounds.
  - Added O(1) scalar request-generation tracking (`SnapshotRequestToken` with `organizationEpoch` and `exitRevision` via `beginSnapshotRequest()` / `mergeSnapshotWithMeta()`) integrated with `LiveTrackingPage.loadSnapshot` in `apps/web/src/app/live-tracking/page.tsx`, so pre-exit HTTP snapshots never resurrect exited vehicles whose cache entries evicted and automatically queue a single convergence refresh.
  - Added deterministic small-limit double-cache-eviction unit & real React UI tests (`telemetry-state.spec.ts` `9/9`, `LiveTrackingViewportLifecycle.spec.tsx` `6/6`), verified full local suite (`79 passed | 10 skipped` Vitest, `typecheck`, `lint`, `prisma:validate`, `build`), external OSM (`68/68`) & fixture PNG (`67/67`) `smoke:maplibre`, and CI Runs `48230297702` (`69bc647`) & `48231635852` (`75ba447`) (all 18 steps `success` on `postgis/postgis:16-3.4`).
  - Normalized `MASTER_ISSUE_REGISTER.md` (`C-01`–`C-21` strictly `VERIFIED`, repaired malformed `C-21` row) and created `PHASE_C_FINAL_AUDIT.md`, `PHASE_C_FINAL_ISSUE_REGISTER.md`, and `PHASE_C_OWNER_ACCEPTANCE_REPORT.md`.

## [0.8.3-phaseC-final-verification] - 2026-12-08
### Fixed / Verified
- Completed final Phase C narrow verification pass (`C-19`–`C-21`) with **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**:
  - `C-19`: Added `knownLatestTimestamps` check in `mergeSnapshotWithCachedRealtime` so slow HTTP snapshots never resurrect exited vehicles whose outside-viewport payloads were evicted under the `500`-entry hard limit while allowing newer valid re-entries.
  - `C-20`: Verified null/object payload guards in `reconcileRealtimeTelemetryUpdate` and confirmed rejected invalid/cross-org frames leave playback, vehicle state, caches, and viewport fetches untouched (plus delayed old-socket rejection across org switches).
  - `C-21`: Reconciled `PROJECT_STATUS.md`, `PHASE_C_COMPLETION_REPORT.md`, `DEVELOPMENT_ROADMAP.md`, `MASTER_ISSUE_REGISTER.md`, `PHASE_C_ACCEPTANCE_CRITERIA.md`, `PHASE_C_TESTING_REPORT.md`, and `PHASE_C_FINAL_REMEDIATION_REPORT.md` with exact `it(...)` test names, 6-category breakdown, `10` locally skipped DB specs explanation, local `77 passed | 10 skipped` Vitest, `71/71` OSM & `76/76` PNG `smoke:maplibre`, and CI Run `48120131310` (`9745f29`).

## [0.8.2-phaseC-narrow-correction] - 2026-12-08
### Fixed / Added
- Completed Phase C narrow correction (`C-19`–`C-21`) with **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**:
  - `C-19`: Enforced unconditional hard limits in `TelemetryRetentionStore` (`500` cached telemetry, `2,000` high-water timestamps) with deterministic 2-tier LRU eviction (no active-vehicle capacity bypass), chronological snapshot timestamp ingestion, `currentVehicles` state preservation on snapshot reconciliation, settled WS delta pruning, and `2,400`-vehicle default-cap tests.
  - `C-20`: Enforced strict `isValidOrganizationId` validation in `reconcileRealtimeTelemetryUpdate`, `LiveTrackingPage`, and `TelemetryGateway.broadcastTelemetry` rejecting missing, `null`, empty, whitespace, invalid-format, and cross-tenant `organizationId` payloads before any state or cache update.
  - `C-21`: Updated `PROJECT_STATUS.md` (`2026-12-08`), `PHASE_C_COMPLETION_REPORT.md`, `DEVELOPMENT_ROADMAP.md`, `MASTER_ISSUE_REGISTER.md` (`C-01`–`C-21`), and `PHASE_C_FINAL_REMEDIATION_REPORT.md`, distinguishing implemented, locally tested (`75 passed | 10 skipped` Vitest + `smoke:maplibre`), CI-verified (`48111215184` on `4e62a4c`), and unexecuted/unverified items cleanly.

## [0.8.1-phaseC-settlement] - 2026-12-08
### Fixed / Added
- Completed consolidated Phase C final settlement (`C-14`–`C-19`) with **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**:
  - `C-19`: Added bounded `TelemetryRetentionStore` (`MAX_CACHED_TELEMETRY_ENTRIES = 500`, `MAX_HIGH_WATER_TIMESTAMP_ENTRIES = 2000`; initial watermark superseded in `0.8.4` by per-vehicle LRU + scalar `exitRevision`/`organizationEpoch` request-generation tracking) in `apps/web/src/lib/telemetry-state.ts`, integrated into `apps/web/src/app/live-tracking/page.tsx`.
  - `C-17`: Upgraded `apps/web/scripts/smoke-maplibre-browser.mjs` to an 18-check headless WebGL smoke + `--presentation-audit` across all 17 desktop & 4 mobile routes with separate external OSM (`57/57` HTTP `200`) and fixture PNG (`65/65` HTTP `200`) reporting, documented in `docs/MAPLIBRE_BROWSER_TESTING.md`.
  - `C-18`: Reconciled project markdown docs and added `PHASE_C_FINAL_REMEDIATION_REPORT.md`.
- Verified locally (`73 passed | 10 skipped` Vitest + external OSM & fixture presentation browser runs) and in GitHub Actions Run `48096585128` (`5448c6a`, Steps `1`–`14` & `26`–`29`, `postgis/postgis:16-3.4`).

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
