# FleetOS — Phase D Test & Skipped-Suite Evidence Report

**Report Date:** 2026-12-30  
**Repository:** `OGlordchaliya/FLEETOS` (`main`)  
**Policy:** Every pass count, fail count, and skip count below is taken directly from post-final-edit local execution (`task-9586`, `task-9592`, `task-9600`) and live GitHub Actions API records for **Run `#67` (`52786348560`) on `6856cdd5c37126241369b1486f0305d2ba77be79`** (extending **Run `#66` (`52573280130`) on `bf1b731`**). **Skipped tests are NEVER counted as passed locally.**

---

## 1. Local Post-Edit Execution Summary (`task-9586`, `task-9592`, `task-9600`)

| Verification Check | Exact Command | Outcome / Exit | Observed Scope & Counts |
|---|---|---:|---|
| **Prisma Schema Validation** | `npm.cmd --workspace @fleetos/api run prisma:validate` (`task-9586`) | `0` (`PASS`) | Schema validated cleanly (`DATABASE_URL` env supplied for session) |
| **TypeScript Typecheck** | `npm.cmd run typecheck` (`task-9586`) | `0` (`PASS`) | **`5/5` workspaces** (`api`, `mobile`, `web`, `map-core`, `shared-types`) |
| **ESLint** | `npm.cmd run lint` (`task-9586`) | `0` (`PASS`) | **`0` warnings, `0` errors** across `api` & `web` (`@fleetos/mobile` has no ESLint config) |
| **Production Builds** | `npm.cmd run build` (`task-9592`) | `0` (`PASS`) | **`4/4` buildable workspaces** (`nest build`, `next build` `15.5.31` **`25/25` routes**, `map-core`, `shared-types`) |
| **Lockfile Consistency** | `npm.cmd ci --dry-run --ignore-scripts` (`task-9586`) | `0` (`PASS`) | `up to date in 4s`; manifests match `package-lock.json` (`node-forge@1.6.0` preserved) |
| **Mobile Config & Metro Export** | *(Prior baseline check — unchanged mobile deps)* | `1` (`BLOCKED`) | `sdkVersion: 53.0.0` valid; Metro failed on missing `expo-router` transitive peer `query-string`; native Android/iOS build unexecuted (`java`/`adb`/`gradle`/`xcodebuild`/`eas` `NOT_INSTALLED`) |
| **`@fleetos/api` Unit & Security (`vitest 5.1.2`)** | `npm.cmd test` (`task-9586`) | `0` | **`36` passed \| `10` skipped (`46`) files — `191` passed \| `27` skipped (`218`) tests, `0` failed** |
| **`@fleetos/mobile` Unit & Auth (`vitest 5.1.2`)** | `npm.cmd test` (`task-9586`) | `0` | **`1` file — `3` passed, `0` failed** (`test/mobile-auth.spec.tsx`) |
| **`@fleetos/web` Component & Unit (`vitest 5.1.2`, `jsdom 29.1.1`)** | `npm.cmd test` (`task-9586`) | `0` | **`9` files — `40` passed, `0` failed** (`IntegrationsPage.spec.tsx` `8/8`, `LiveTrackingViewportLifecycle.spec.tsx` `6/6`, etc.) |
| **`@fleetos/map-core` Unit (`vitest 5.1.2`)** | `npm.cmd test` (`task-9586`) | `0` | **`1` file — `3` passed, `0` failed** |
| **Combined Monorepo Total** | `npm.cmd test` (`task-9586`) | **`0` (`PASS`)** | **`47` passed \| `10` skipped (`57`) files — `237` passed \| `27` skipped (`264`) tests, `0` failed** (`27/27` locally skipped integration tests passed live in **CI `#67`**) |
| **Live Dependency Security Gate** | `node infra/scripts/ci-dependency-audit.mjs` (`task-9600`) | **`1` (`BLOCKED`)** | Root prod `0` crit, `2` high, `19` mod (`21` total); full `0` crit, `2` high (`devOnlyHighOrCrit=0`), `20` mod (`22` total); `@fleetos/api` `0 crit / 0 high / 3 mod`; `@fleetos/web` `0/0/0`; `@fleetos/shared-types` `0/0/0`; `@fleetos/map-core` `0/0/0`; `@fleetos/mobile` `0 crit / 2 high / 17 mod` (`tar@7.5.24`, `image-size@1.2.1` unapproved -> fail-closed `exit 1`; `node-forge@1.6.0` clean) |

### Key Phase D Test Suites Executed in `task-9586`
- `test/gps/teltonika-tcp-gateway.spec.ts` (**`11/11`**): All 10 baseline & TLS/mTLS restart/drain/rollback tests plus new test #11 verifying concatenated Codec 8E frames inside one TCP chunk, `maxPacketsPerMinute` flood disconnect, premature half-close during async persistence with zero `ERR_STREAM_WRITE_AFTER_END`, duplicate `startListener()` rejection, and live unpaired -> paired transition on an open socket.
- `test/gps/samsara-adapter.spec.ts` (**`8/8`**) & `test/gps/geotab-adapter.spec.ts` (**`7/7`**): Added onboarding `webhookSecret` base64/`>=16B` key rejection, `AbortError` timeout propagation, non-object webhook rejection, and `/apiv1` redirect normalization.
- `test/gps/oem-sync-security.spec.ts` (**`8/8`**): Added per-integration concurrent `syncIntegrationTelemetry()` lock verification and dual-capable `SAMSARA` `webhookSecretHash` drift detection inside `verifyIntegration()`.
- `test/gps/webhook-security.spec.ts` (**`6/6`**), `test/gps/telemetry-processor-and-security.spec.ts` (**`6/6`**), `test/gps/telemetry-validation-adapters.spec.ts` (**`7/7`**), & `test/gps/telemetry-gateway.spec.ts` (**`3/3`**): Verified `SUSPENDED` org & paused `integrationConfig` fail-closed guards, out-of-range `heading`/`odometerKm`/`accuracyMeters`/`deviceIdentifier > 120`/pre-2000 bounds, and empty/non-string WS `organizationId` subscription denial.
- `test/queues/queues-and-sweepers.spec.ts` (**`13/13`**) & `test/health.service.spec.ts` (**`8/8`**): Added concurrent idempotent `onModuleDestroy()` / `closeRedisClients()` serialization across `TelemetryIngestWorker`, `MaintenanceSweeperWorker`, `TelemetryQueueService`, `RedisService`, & `RedisIoAdapter`, plus `bullmq@5.x`/`ioredis@5.x` version checks & `BullMQ` Redis outage `503` degradation.
- `apps/web/test/IntegrationsPage.spec.tsx` (**`8/8`**): Added Step 2 integration selection & trimmed `deviceIdentifier` validation plus button disable states (`Registering...`, `Pairing...`, `Sending...`).

---

## 2. Live CI Execution Baseline (GitHub Actions **Run `#67` / `52786348560`** on `6856cdd`)

All `7` isolated CI jobs executed against final code commit `6856cdd5c37126241369b1486f0305d2ba77be79` (`2026-12-30T15:58:44Z`–`16:18:38Z`), following **Run `#66` (`52573280130` on `bf1b731`)**:
- **`app-verify` (`163387980756`):** `completed / success` — Steps `1`–`15` passed: DB migrations/seed (`postgis/postgis:16-3.4`), `redis:7-alpine`, `chainguard/minio`, monorepo unit/security suite (`task-9586` changes live!), Chromium MapLibre WebGL smoke (Step `13`), **`Live Integration Suite`: `total=27 passed=27 failed=0 skipped=0 todo=0`** (`0` errors, `telemetry-pipeline-e2e` `4/4`), and **`M-01 Restore Drill`: `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`**.
- **`build-api-image` (`163387981315`) & `build-web-image` (`163387981362`):** `completed / success` (non-root `UID!=0`, zero `/app` `.env`/key leaks, live HTTP `/health/live` `200`, `/health/ready` `503` w/o DB, web `GET /` `200`).
- **`trivy-api` (`163398863903`) & `trivy-web` (`163399010327`):** `completed / success` (`aquasec/trivy:0.77.0`: **`PASS: critical=0(fixable=0), high=0(fixable=0)`** on BOTH container images).
- **`dependency-audit` (`163387981406`) & `release-gate` (`163400413740`):** `completed / failure` — intentionally fail-closed `BLOCKED` enforcing `AUDIT-NEW-31` strictly on `@fleetos/mobile` `image-size@1.2.1` & `tar@7.5.24` (`node-forge@1.6.0` cleared!); uploaded all `6` artifacts (`fleetos-api-image` `120,779,891` B, `fleetos-web-image` `190,660,462` B, `trivy-api-reports` `16,655` B, `trivy-web-reports` `12,078` B, `dependency-audit-reports` `19,584` B, `release-gate-decision` `1,878` B).

---

## 3. Complete Inventory of All 27 Locally Skipped Tests (`apps/api/test/integration/*.integration.spec.ts`)

Why skipped locally: **Zero local `docker`, `psql`, `redis-server`, or MinIO daemons exist on the Windows workstation (`B-12` `ACCEPTED_RISK`; `RUN_DB_INTEGRATION_TESTS` / `RUN_REDIS_INTEGRATION_TESTS` / `RUN_MINIO_INTEGRATION_TESTS` unset).** All 27 tests execute automatically and passed `27/27 (0 failed, 0 skipped)` inside CI (`postgis:16-3.4` + `redis:7-alpine` + `chainguard/minio`).

| # | Spec File | Exact `it(...)` Test Name | Local Skip Reason | Needs External Vendor Creds? | Needs Physical Hardware? | Env Dependent? | Executed & Passed in CI (`Run #67`)? | Genuine Coverage Gap? |
|---:|---|---|---|---|---|---|---|---|
| 1 | `distributed-throttle-redis.integration.spec.ts` | `shares atomic Redis rate limits across two independent NestJS HTTP instances, resets after TTL, and sets non-immortal TTLs` | `RUN_REDIS_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`redis`) | **Yes (`3/3`)** | Local-only env gap |
| 2 | `distributed-throttle-redis.integration.spec.ts` | `blocks trailing-slash and spoofed X-Forwarded-For bypasses on sensitive auth routes across instances` | `RUN_REDIS_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`redis`) | **Yes (`3/3`)** | Local-only env gap |
| 3 | `distributed-throttle-redis.integration.spec.ts` | `enforces independent shared per-user and per-tenant quotas across instances and fails closed (503) on auth outage without leaking Redis details` | `RUN_REDIS_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`redis`) | **Yes (`3/3`)** | Local-only env gap |
| 4 | `object-storage-minio.integration.spec.ts` | `verifies bucket readiness, full upload -> presigned retrieval -> delete, missing object, unauthorized/cross-tenant denial, invalid/oversized payloads, outage, and orphan rollback on real MinIO` | `RUN_MINIO_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`minio`) | **Yes (`2/2`)** | Local-only env gap |
| 5 | `object-storage-minio.integration.spec.ts` | `F-01: persists Document metadata in real PostgreSQL (fleetos_app RLS) paired with live MinIO object upload, presigned GET & delete` | `RUN_MINIO_INTEGRATION_TESTS !== 'true'` (+PG) | No | No | Yes (`minio`+`pg`) | **Yes (`2/2`)** | Local-only env gap |
| 6 | `phase-e-fleet-ops.integration.spec.ts` | `E-01 to E-08: executes full multi-tenant fleet lifecycle & verifies exact DB dashboard aggregations` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`1/1`)** | Local-only env gap |
| 7 | `phase-fghi-rls.integration.spec.ts` | `enforces FORCE ROW LEVEL SECURITY, missing-GUC fail-closed, and cross-tenant CRUD denial across all 3 new tables` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`1/1`)** | Local-only env gap |
| 8 | `phase-g-auth.integration.spec.ts` | `executes register -> login -> list sessions -> refresh rotation -> reuse detection -> logout-all on real PostgreSQL dual roles` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`1/1`)** | Live SMTP delivery stays separate under `K-01` |
| 9 | `phase-i-reports.integration.spec.ts` | `reconciles COST_PER_KM, DRIVER_SAFETY, FLEET_UTILIZATION, FUEL_EXPENSES & MAINTENANCE_EXPENSES against real DB rows and isolates tenants` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`1/1`)** | Local-only env gap |
| 10 | `postgis-spatial.integration.spec.ts` | `provisions PostGIS extension, SRID 4326 spatial columns, auto-sync triggers, and all 5 GiST spatial indexes` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgis`) | **Yes (`3/3`)** | Local-only env gap |
| 11 | `postgis-spatial.integration.spec.ts` | `enforces tenant isolation across PostGIS viewport, geodesic radius, and paginated route playback queries as fleetos_app` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgis`) | **Yes (`3/3`)** | Local-only env gap |
| 12 | `postgis-spatial.integration.spec.ts` | `validates PostGIS polygon/circle geofence storage, spatial vehicle classification, update triggers, and ENTER/EXIT state transitions` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgis`) | **Yes (`3/3`)** | Local-only env gap |
| 13 | `queue-redis.integration.spec.ts` | `enforces queue status tenant-scoping, connects Socket.IO Redis adapter, and falls back reliably on unreachable Redis` | `RUN_REDIS_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`redis`) | **Yes (`3/3`)** | Local-only env gap |
| 14 | `queue-redis.integration.spec.ts` | `enqueues a tenant-scoped telemetry batch to BullMQ and processes it end-to-end via Worker` | `RUN_REDIS_INTEGRATION_TESTS !== 'true'` (+PG) | No | No | Yes (`redis`+`pg`) | **Yes (`3/3`)** | Local-only env gap |
| 15 | `queue-redis.integration.spec.ts` | `D1-AUDIT-01: tracks real BullMQ worker lifecycle transitions against live Redis in HealthService & HealthController` | `RUN_REDIS_INTEGRATION_TESTS !== 'true'` (+PG) | No | No | Yes (`redis`+`pg`) | **Yes (`3/3`)** | Local-only env gap |
| 16 | `telemetry-pipeline-e2e.integration.spec.ts` | `ingests webhook asynchronously through BullMQ + Worker -> PostgreSQL/PostGIS with strict tenant & role scoping` | `RUN_DB_INTEGRATION_TESTS !== 'true'` (+Redis) | No | No | Yes (`pg`+`redis`) | **Yes (`4/4`)** | Local-only env gap |
| 17 | `telemetry-pipeline-e2e.integration.spec.ts` | `ST1-01: tolerates concurrent duplicate telemetry packets in real PostgreSQL without SQLSTATE 25P02 TX abort` | `RUN_DB_INTEGRATION_TESTS !== 'true'` (+Redis) | No | No | Yes (`pg`+`redis`) | **Yes (`4/4`)** | Local-only env gap |
| 18 | `telemetry-pipeline-e2e.integration.spec.ts` | `ST1-03/ST1-04/ST1-06: retries via BullMQ until exhaustion, drains DLQ on shutdown, rolls back on queue outage, and prevents concurrent duplicate replays` | `RUN_DB_INTEGRATION_TESTS !== 'true'` (+Redis) | No | No | Yes (`pg`+`redis`) | **Yes (`4/4`)** | Local-only env gap |
| 19 | `telemetry-pipeline-e2e.integration.spec.ts` | `ST1-05: rolls back offline device transition when alert creation fails and succeeds atomically on retry` | `RUN_DB_INTEGRATION_TESTS !== 'true'` (+Redis) | No | No | Yes (`pg`+`redis`) | **Yes (`4/4`)** | Local-only env gap |
| 20 | `tenant-rls.integration.spec.ts` | `verifies fleetos_app, fleetos_auth & fleetos_auth_definer least-privilege separation and FORCE RLS on all 26 tables` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`8/8`)** | Note: covers core 26 + 3 new tables verified in `#7` = 29 |
| 21 | `tenant-rls.integration.spec.ts` | `fails closed on missing or invalid/malformed tenant context across all 26 tables` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`8/8`)** | Local-only env gap |
| 22 | `tenant-rls.integration.spec.ts` | `isolates Tenant A reads, updates, and deletes from Tenant B across all 26 tables` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`8/8`)** | Local-only env gap |
| 23 | `tenant-rls.integration.spec.ts` | `blocks cross-tenant INSERT (WITH CHECK) across all 26 tables while scoped to Tenant A` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`8/8`)** | Local-only env gap |
| 24 | `tenant-rls.integration.spec.ts` | `resets tenant GUC on commit so single-connection pooling never leaks across requests` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`8/8`)** | Local-only env gap |
| 25 | `tenant-rls.integration.spec.ts` | `rejects GUC spoofing, SET ROLE impersonation, unauthorized SECURITY DEFINER calls, and fleetos_app execution` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`8/8`)** | Includes `fn_gps_resolve_tcp_device_by_imei` deny |
| 26 | `tenant-rls.integration.spec.ts` | `enforces real PostgreSQL webhook_receipts atomic commit/rollback, replay rejection, and vehicle association checks under dual roles` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`8/8`)** | Local-only env gap |
| 27 | `tenant-rls.integration.spec.ts` | `executes D-03 offline device sweeper, D-07 expired webhook receipt reaper, and Stage 1 DLQ replay safely under dual PostgreSQL roles` | `RUN_DB_INTEGRATION_TESTS !== 'true'` | No | No | Yes (`postgres`) | **Yes (`8/8`)** | Local-only env gap |
