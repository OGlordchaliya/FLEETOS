# FleetOS — Phase D Test & Skipped-Suite Evidence Report

**Report Date:** 2026-12-29  
**Repository:** `OGlordchaliya/FLEETOS` (`main`)  
**Policy:** Every pass count, fail count, and skip count below is taken directly from actual post-edit command execution (`task-8427`, `task-8520`, `task-8515`, `npm.cmd ls`) and authenticated/public GitHub Actions API records (**Run `#62` / `52150831272`** on `c95752d`, covering all Stage 1 & Stage 2 live integration specs prior to the final TLS-rotation hardening & `node-forge@1.6.0` patch). **Skipped tests are NEVER counted as passed locally.**

---

## 1. Local Post-Edit Execution Summary (`task-8427`, `task-8520`, `task-8515`)

| Verification Check | Exact Command | Outcome / Exit | Observed Scope & Counts |
|---|---|---:|---|
| **Prisma Schema Validation** | `npm.cmd run prisma:validate --workspace=@fleetos/api` (`task-8427`) | `0` (`PASS`) | Schema validated cleanly (ephemeral session `DATABASE_URL`) |
| **TypeScript Typecheck** | `npm.cmd run typecheck` (`task-8427`) | `0` (`PASS`) | **`5/5` workspaces** (`api`, `mobile`, `web`, `map-core`, `shared-types`) |
| **ESLint** | `npm.cmd run lint` (`task-8427`) | `0` (`PASS`) | **`0` warnings, `0` errors** (`next lint` Next 16 deprecation warning noted) |
| **Production Builds** | `npm.cmd run build` (`task-8427`) | `0` (`PASS`) | **`4/4` buildable workspaces** (`nest build`, `next build` `15.5.31` **`25/25` routes**, `map-core`, `shared-types`) |
| **`@fleetos/api` Unit & Security (`vitest 5.1.2`)** | `npm.cmd test` (`task-8520`) | `0` | **`36` passed \| `10` skipped (`46`) files — `180` passed \| `27` skipped (`207`) tests, `0` failed** |
| **`@fleetos/mobile` Unit & Auth (`vitest 5.1.2`)** | `npm.cmd test` (`task-8520`) | `0` | **`1` file — `3` passed, `0` failed** (`test/mobile-auth.spec.tsx`) |
| **`@fleetos/web` Component & Unit (`vitest 5.1.2`, `jsdom 29.1.1`)** | `npm.cmd test` (`task-8520`) | `0` | **`9` files — `39` passed, `0` failed** (`IntegrationsPage.spec.tsx` `7/7`, `LiveTrackingViewportLifecycle.spec.tsx` `6/6`, etc.) |
| **`@fleetos/map-core` Unit (`vitest 5.1.2`)** | `npm.cmd test` (`task-8520`) | `0` | **`1` file — `3` passed, `0` failed** |
| **Combined Monorepo Vitest Total** | `task-8520` | **`0`** | **`47` passed \| `10` skipped (`57`) files — `225` passed \| `27` skipped (`252`) tests, `0` failed** |
| **Live Dependency Security Gate** | `node infra/scripts/ci-dependency-audit.mjs` (`task-8515`, post `node-forge@1.6.0` patch) | **`1` (`BLOCKED`)** | Root prod `0` crit, `2` high, `19` mod (`21` total); full `0` crit, `2` high (`devOnlyHighOrCrit=0`), `20` mod (`22` total); `@fleetos/api` `0 crit / 0 high / 3 mod`; `@fleetos/web` `0/0/0`; `@fleetos/mobile` `0 crit / 2 high / 17 mod` (`tar@7.5.24`, `image-size@1.2.1` unapproved -> fail-closed `exit 1`; transitive `node-forge@1.4.4 -> 1.6.0` safely patched) |

### Key Phase D Test Suites Executed in `task-8520`
- `test/gps/teltonika-tcp-gateway.spec.ts` (**`10/10`**): Codec `0x08`/`0x8E` + `NX`, CRC-16/IBM, Luhn IMEI handshake, SHA-256 `dataField` `packetFingerprint`, unpaired `ACK=0` (inline + BullMQ enqueue-block), `consecutiveBadFrames >= 5` disconnect, pre-auth `10s` handshake timeout, prod non-loopback raw-TCP reject, **and 12 real `node:tls` TLS 1.2+/mTLS scenarios**: expired server cert / mismatched key-cert / expired CA startup blocks, initial mTLS connection inspecting server `fingerprint256`/`serialNumber`/`subject`/`issuer`/`valid_to`, untrusted CA & missing client cert rejection, hot rotation (`srvCert1 -> srvCert2` + `srvKeys2`) proved via **new post-rotation `tls.connect` inspecting changed wire certificate**, failed rotations (expired/mismatched/mTLS downgrade) preserving active context & subsequent connections, concurrent connections spanning live rotation (`Promise.all`), **live CA trust-store rotation** (`ca1 -> ca1+ca2 -> ca2` accepting `cliCert2` & rejecting `cliCert1`), and disk-backed `TcpTelemetryService.reloadTlsCertificates()`.
- `test/gps/samsara-adapter.spec.ts` (**`7/7`**): Credential normalization, SSRF blocks, base64 webhook HMAC + replay window, malformed `X-Samsara-Event-Id` reject, cursor pagination (empty page & loop guard), `429`/`503` backoff, oversized/control-char cursor rejection.
- `test/gps/geotab-adapter.spec.ts` (**`6/6`**): Password/session validation, SSRF redirect rejection, cluster `path` redirect, expired session renewal, closest-timestamp `StatusData` matching, multi-page `StatusData` (`500` rows/page) pagination, hex cursor validation & NaN filtering.
- `test/gps/oem-sync-security.spec.ts` (**`7/7`**): Cross-tenant sync block (`403`/`404`), device-ownership & quota enforcement, `syncCursorJson` secret stripping, renewed `sessionId` persistence (including surviving transient telemetry write errors), non-`ACTIVE` `syncIntegrationDevices()` block, zero-accepted cursor/`lastSyncedAt` preservation, DNS-rebinding & socket `redirect: 'error'` proof.
- `test/gps/integration-onboarding.spec.ts` (**`7/7`**): `D-08` catalog capabilities, AEAD (`org:provider`) encryption & secret redaction, input validation, `SAVED_UNVERIFIED`/`FAILED`/`VERIFIED`/rotated states, polling `verifyIntegration()` live `checkAccountHealth()` `VERIFIED` persistence, JWT/Tenant/RBAC HTTP guards, `GEOTAB` onboarding.
- `test/queues/queues-and-sweepers.spec.ts` (**`11/11`**): Stage 1 Redis config/URI redaction, BullMQ retries, DLQ replay atomic claim & enum checks, offline/reaper/document sweepers, `waitUntilReady()` teardown rejection safety.
- `test/security/ci-policy-gates.spec.ts` (**`10/10`**): `AUDIT-NEW-32` 11-field exception validation & `AUDIT-NEW-33` 15-scenario release-gate resilience.
- `apps/web/test/IntegrationsPage.spec.tsx` (**`7/7`**): `SIMULATOR`, `GENERIC_WEBHOOK`, `THIRD_PARTY_WEBHOOK`, `GEOTAB`, unsupported `SAMSARA`, `Sync Devices`/`Sync Telemetry`, `Check Status`, `Rotate Credentials` (`url` + `Show secret`), ARIA accessibility labels & `aria-pressed`, zero Web Storage writes.

---

## 2. Live CI Execution Baseline (GitHub Actions **Run `#62` / `52150831272`** on `c95752d`)

All `7` isolated CI jobs executed prior to the `2026-12-29` TLS rotation test expansion & `node-forge@1.6.0` patch (following `Run #61` / `52143271134` on ZIP27 baseline `1a8b2d4`):
- **`app-verify` (`161261125750`):** `completed / success` — DB migrations/seed (`postgis/postgis:16-3.4`), `redis:7-alpine`, `chainguard/minio`, Chromium MapLibre WebGL smoke, **`Live Integration Suite`: `total=27 passed=27 failed=0 skipped=0 todo=0`**, **`M-01 Restore Drill`: `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`**.
- **`build-api-image` (`161261125719`) & `build-web-image` (`161261125324`):** `completed / success` (non-root `UID!=0`, zero `/app` `.env`/key leaks, live HTTP `/health/live` `200`, `/health/ready` `503` w/o DB, web `GET /` `200`).
- **`trivy-api` (`161261504822`) & `trivy-web` (`161261891288`):** `completed / success` (`aquasec/trivy:0.77.0`: **`PASS: critical=0(fixable=0), high=0(fixable=0)`** on both images).
- **`dependency-audit` (`161261125759`) & `release-gate` (`161262479332`):** `completed / failure` — intentionally fail-closed `BLOCKED` enforcing `AUDIT-NEW-31` (`@fleetos/mobile` `tar@7.5.24` & `image-size@1.2.1`); uploaded all `6` artifacts (`release-gate-decision`: `1,874` B).

> The final TLS-rotation hardening + `node-forge@1.6.0` commit will be pushed and verified against fresh GitHub Actions **Run `#63`**.

---

## 3. Complete Inventory of All 27 Locally Skipped Tests (`apps/api/test/integration/*.integration.spec.ts`)

Why skipped locally: **Zero local `docker`, `psql`, `redis-server`, or MinIO daemons exist on the Windows workstation (`B-12` `ACCEPTED_RISK`; `RUN_DB_INTEGRATION_TESTS` / `RUN_REDIS_INTEGRATION_TESTS` / `RUN_MINIO_INTEGRATION_TESTS` unset).** All 27 tests execute automatically and passed `27/27 (0 failed, 0 skipped)` inside CI (`postgis:16-3.4` + `redis:7-alpine` + `chainguard/minio`).

| # | Spec File | Exact `it(...)` Test Name | Local Skip Reason | Needs External Vendor Creds? | Needs Physical Hardware? | Env Dependent? | Executed & Passed in CI (`Run #62`)? | Genuine Coverage Gap? |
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
