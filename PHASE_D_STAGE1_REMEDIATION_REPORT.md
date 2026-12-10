# FleetOS — Phase D Stage 1 Remediation Report (`ST1-01` – `ST1-06`)

**Report Date:** 2026-12-11  
**Remediation Code Commit:** `af2710a57bbb391ee042dfdf5fc5d3f6f87d9a2c` (CI Run `48356403898`, `completed / success`)  
**Live CI Verification Commit:** `789f8770c9462ff99cb33f156b8b84a56877c79e` (CI Run `48624932344`, `completed / success` — Step `14` annotation `total=17 passed=17 failed=0 skipped=0 todo=0`)  
**Authorization Scope:** Strict Phase D Stage 1 remediation ONLY (**`D-04` Samsara, `D-05` Geotab, `D-06` Teltonika remain PAUSED / NOT STARTED**).

---

## Executive Summary

All six Stage 1 findings identified in [PHASE_D_STAGE1_FINAL_AUDIT.md](./PHASE_D_STAGE1_FINAL_AUDIT.md) (`ST1-01`–`ST1-06`) have been implemented in production code, verified locally via static/unit/WebGL checks (`prisma validate`, `typecheck` 5/5, `lint` `0` errors, `build` 22/22 routes, `smoke:maplibre` `64/64` PNG tiles, `91 passed | 17 skipped` unit tests), **and verified end-to-end against live PostgreSQL 16 + PostGIS 3.4 + Redis 7 in GitHub Actions CI (`48356403898` and `48624932344`) with all `17/17` integration specs passing (`0` failed, `0` skipped, `0` pending).**

---

## Issue-by-Issue Remediation Register (`ST1-01` – `ST1-06`)

### 1. `ST1-01` — PostgreSQL Transaction-Abort Handling (Severity: `HIGH`)
- **Original Problem:** `TelemetryProcessorService.processReadingsInTransaction()` handled concurrent unique key collisions on `(deviceId, recordedAt)` by catching Prisma `P2002` around `tx.telemetryEvent.create(...)` inside an active `runInTenantTransaction`.
- **Root Cause:** In PostgreSQL, an unhandled `SQLSTATE 23505` inside an open `BEGIN...COMMIT` transaction block aborts the entire transaction (`SQLSTATE 25P02`), failing all subsequent SQL statements in that batch even though JavaScript caught the exception. Mocked unit tests previously hid this behavior.
- **Files Modified:**
  - [apps/api/src/gps/telemetry-processor.service.ts](./apps/api/src/gps/telemetry-processor.service.ts)
  - [apps/api/test/gps/telemetry-processor-and-security.spec.ts](./apps/api/test/gps/telemetry-processor-and-security.spec.ts)
  - [apps/api/test/integration/queue-redis.integration.spec.ts](./apps/api/test/integration/queue-redis.integration.spec.ts)
  - [apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts](./apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts)
- **Technical Solution:** Evaluated `createMany({ skipDuplicates: true })` vs `SAVEPOINT` and replaced `try { tx.telemetryEvent.create(...) } catch (P2002)` with `tx.telemetryEvent.createMany({ data: [...], skipDuplicates: true })`, which compiles to PostgreSQL `INSERT ... ON CONFLICT DO NOTHING`. When `inserted.count === 0`, `duplicates++` is recorded without emitting `23505` or aborting the surrounding tenant transaction, while non-unique constraint/type/FK errors still throw normally. Preserved existing `findUnique` fast-path skip, batch order, monotonic `VehicleLocation` / `GpsDevice` updates, and post-commit effects.
- **Tests Performed & Results:**
  - Unit suite (`telemetry-processor-and-security.spec.ts`, `5/5` passed): verified `skipDuplicates: true` payload persistence (`fuelLevelPct`, `sensorsJson`, `ingestProtocol`), `{ count: 0 }` collision handling, and subsequent batch reading persistence in the same transaction without errors.
  - Live PostgreSQL concurrency test (`telemetry-pipeline-e2e.integration.spec.ts` `ST1-01`): skipped locally (`0` executed / `4` skipped due to absent local PostgreSQL); **executed & passed in CI Runs `48356403898` and `48624932344` (`telemetry-pipeline-e2e.integration.spec.ts: 4 passed, 0 non-passed`)**.
- **Remaining Risks:** Concurrent non-duplicate updates on the very first `VehicleLocation` row for a vehicle continue to rely on Prisma PostgreSQL `upsert`; high-throughput GPS ingestion benchmarks remain scheduled for Phase L (`L-02`). Local Windows developer workstation lacks Docker/PostgreSQL (`ACCEPTED_RISK` `B-12`).
- **Final Status:** **`FIXED`** (Code, unit checks, and live CI PostgreSQL verification completed).

---

### 2. `ST1-02` — Cross-Tenant Queue Information Exposure (Severity: `MEDIUM`)
- **Original Problem:** `GET /api/v1/gps/queues/status` required only `PermissionCode.INTEGRATIONS_READ` (granted to tenant `FLEET_MANAGER`, `ORG_ADMIN`, `ORG_OWNER`) and returned global cross-tenant BullMQ `ingestCounts`, `dlqCounts`, and `sweeperCounts` to any tenant caller.
- **Root Cause:** Endpoint did not distinguish `auth.isPlatformSuperAdmin` from ordinary tenant callers and lacked tenant-scoped dead-letter summary queries under `FORCE RLS`.
- **Files Modified:**
  - [apps/api/src/gps/gps.controller.ts](./apps/api/src/gps/gps.controller.ts)
  - [apps/api/src/gps/gps.service.ts](./apps/api/src/gps/gps.service.ts)
  - [apps/api/src/queues/telemetry-queue.service.ts](./apps/api/src/queues/telemetry-queue.service.ts)
  - [apps/api/test/queues/queues-and-sweepers.spec.ts](./apps/api/test/queues/queues-and-sweepers.spec.ts)
  - [apps/api/test/integration/queue-redis.integration.spec.ts](./apps/api/test/integration/queue-redis.integration.spec.ts)
  - [apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts](./apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts)
- **Technical Solution:** Passed verified `@CurrentAuth() auth: AuthContext` from `GpsController.getQueueStatus(auth)` through `GpsService` and `TelemetryQueueService`. Added `computeTenantDeadLetterSummary(prisma, organizationId)` running strictly inside `runInTenantTransaction(organizationId, ...)`. Ordinary tenant callers with `INTEGRATIONS_READ` receive `scope: 'tenant'`, `organizationId`, driver/Redis health booleans, and `tenantDeadLetters: { pending, requeued, discarded }`, with global Redis queue counts completely omitted. Global `ingestCounts`, `dlqCounts`, and `sweeperCounts` are returned only when `auth.isPlatformSuperAdmin === true` (`scope: 'platform'`). Preserved `PermissionsGuard` rejection for all non-privileged roles.
- **Tests Performed & Results:**
  - Unit & RBAC role-matrix suite (`queues-and-sweepers.spec.ts` `ST1-02`, passed): verified all `10` roles (`OPERATIONS_MANAGER`, `DISPATCHER`, `MAINTENANCE_MANAGER`, `DRIVER`, `ACCOUNTANT`, `VIEWER` throw `ForbiddenException`; `FLEET_MANAGER`, `ORG_ADMIN`, `ORG_OWNER` receive `scope: 'tenant'` with undefined global counts; `PLATFORM_SUPER_ADMIN` receives `scope: 'platform'` with global counts).
  - Live Redis/PostgreSQL checks (`queue-redis.integration.spec.ts: 2 passed, 0 non-passed`, `telemetry-pipeline-e2e.integration.spec.ts: 4 passed, 0 non-passed` in CI Run `48624932344`).
- **Remaining Risks:** Platform-wide global BullMQ metrics (`ingestCounts`, `dlqCounts`, `sweeperCounts`) continue to be intentionally shared across Platform Super Admins; tenant operators see tenant-scoped dead letters only.
- **Final Status:** **`FIXED`** (Authorization boundary, tenant/platform payload scoping, and live Redis+PG E2E verification completed).

---

### 3. `ST1-03` — Dead-Letter Replay Safety (Severity: `MEDIUM`)
- **Original Problem:** (1) `GET /api/v1/gps/dead-letters?status=` accepted arbitrary invalid enum strings without query validation, triggering unhandled Prisma 500 errors. (2) `GpsService.replayDeadLetter()` checked `status === PENDING` with `findFirst()` and updated status afterward, allowing concurrent POSTs to double-enqueue replay jobs into BullMQ.
- **Root Cause:** Missing `ParseEnumPipe` on controller query parameter and non-atomic check-then-act transaction flow executing external Redis enqueue before locking/claiming the dead-letter row.
- **Files Modified:**
  - [apps/api/src/gps/gps.controller.ts](./apps/api/src/gps/gps.controller.ts)
  - [apps/api/src/gps/gps.service.ts](./apps/api/src/gps/gps.service.ts)
  - [apps/api/src/queues/telemetry-queue.service.ts](./apps/api/src/queues/telemetry-queue.service.ts)
  - [apps/api/test/queues/queues-and-sweepers.spec.ts](./apps/api/test/queues/queues-and-sweepers.spec.ts)
  - [apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts](./apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts)
- **Technical Solution:** Added `new ParseEnumPipe(DeadLetterStatus, { optional: true })` to `GpsController.listDeadLetters()` plus defense-in-depth enum validation in `TelemetryQueueService.listDeadLetters()`. Refactored `GpsService.replayDeadLetter()` inside `runInTenantTransaction` to claim `PENDING -> REQUEUED` atomically first using `tx.telemetryDeadLetter.updateMany({ where: { id, organizationId, status: PENDING }, data: { status: REQUEUED, requeuedAt, resolvedById } })`. When `claim.count === 0`, distinguishes `NotFoundException` vs `BadRequestException("Already ...")`. Any subsequent payload error or `enqueueTelemetryBatch()` Redis failure rolls back the PostgreSQL transaction automatically so `status` stays `PENDING`. Added bounded `waitUntilReady()` readiness check in `enqueueTelemetryBatch()` so unreachable Redis fails fast inside TX instead of hanging DB locks.
- **Tests Performed & Results:**
  - Unit tests (`queues-and-sweepers.spec.ts`, passed): validated `ParseEnumPipe` on `undefined`/`PENDING`/invalid/empty values, `TelemetryQueueService.listDeadLetters` invalid enum rejection, serialized lock-contention double-replay test (`1` fulfilled, `1` `BadRequestException`, `1` enqueue), and Redis outage rollback leaving status `PENDING`.
  - Live PostgreSQL + Redis concurrent `Promise.allSettled` & dead-Redis rollback tests (`telemetry-pipeline-e2e.integration.spec.ts: 4 passed, 0 non-passed` in CI Runs `48356403898` and `48624932344`).
- **Remaining Risks:** In the ultra-narrow edge case where `enqueueTelemetryBatch` commits to Redis and the PostgreSQL connection drops before `COMMIT`, `TelemetryProcessorService` `ST1-01` `skipDuplicates` ensures re-execution remains idempotent, though the dead-letter row would stay `PENDING` until replayed/reconciled.
- **Final Status:** **`FIXED`** (Code, `ParseEnumPipe`, atomic `updateMany`, unit tests, and live CI PostgreSQL+Redis concurrency/outage verification completed).

---

### 4. `ST1-04` — Worker Shutdown & Redis Resilience (Severity: `MEDIUM`)
- **Original Problem:** (1) `TelemetryIngestWorker` invoked `void this.handleTerminalFailure(...)` unawaited in `worker.on('failed')`, allowing graceful shutdown (`onModuleDestroy()`) to tear down `PrismaService`/`RedisService` before DLQ writes committed. (2) `RedisIoAdapter.connectToRedis()` failed on first dial without bounded retry, backoff recovery, or tracked server upgrades, trapping WebSockets in memory-only mode. (3) Redis driver errors were logged/returned without scrubbing embedded URI credentials or inline `AUTH`/`password` tokens.
- **Root Cause:** Untracked fire-and-forget async event callbacks, unbounded blocking/no-retry startup dials, and un-sanitized raw `error.message` forwarding.
- **Files Modified:**
  - [apps/api/src/queues/queue.config.ts](./apps/api/src/queues/queue.config.ts)
  - [apps/api/src/queues/redis.service.ts](./apps/api/src/queues/redis.service.ts)
  - [apps/api/src/queues/telemetry-queue.service.ts](./apps/api/src/queues/telemetry-queue.service.ts)
  - [apps/api/src/queues/telemetry-ingest.worker.ts](./apps/api/src/queues/telemetry-ingest.worker.ts)
  - [apps/api/src/queues/maintenance-sweeper.worker.ts](./apps/api/src/queues/maintenance-sweeper.worker.ts)
  - [apps/api/src/queues/redis-io.adapter.ts](./apps/api/src/queues/redis-io.adapter.ts)
  - [apps/api/test/queues/queues-and-sweepers.spec.ts](./apps/api/test/queues/queues-and-sweepers.spec.ts)
  - [apps/api/test/integration/queue-redis.integration.spec.ts](./apps/api/test/integration/queue-redis.integration.spec.ts)
  - [apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts](./apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts)
- **Technical Solution:**
  1. Added `sanitizeConnectionErrorMessage()` in `queue.config.ts` and applied it across `RedisService`, `TelemetryQueueService`, `TelemetryIngestWorker`, `MaintenanceSweeperWorker`, and `RedisIoAdapter`.
  2. Refactored `TelemetryIngestWorker` `'failed'` handler into `onWorkerFailed()`, tracking in-flight DLQ promises in `pendingTerminalFailures` and draining them cleanly via `Promise.allSettled` loop inside `onModuleDestroy()` after `worker.close()`.
  3. Bounded `RedisService.ping()` with `2,500ms` timeout + limited retry probe client; added `queuePrefix?: string` for isolated Redis integration testing.
  4. Rebuilt `RedisIoAdapter` with bounded startup retries (`maxAttempts`, `retryDelayMs`, `connectTimeoutMs`), reliable `'memory-fallback'` status reporting (`getStatus()`), clean client/timer cancellation on `close()`, optional `.unref()` background recovery timer, and live `server.adapter()` + room migration (`addAll`) upon recovery.
- **Tests Performed & Results:**
  - Unit tests (`queues-and-sweepers.spec.ts` `ST1-04`, passed): verified secret scrubbing (`redis://`, `AUTH`, `password=`), deferred DLQ write blocking `onModuleDestroy()` until completion, rejected DLQ promise safe settling on shutdown, `RedisIoAdapter` unreachable fallback (`memory-fallback` + sanitized `lastError`), and multi-attempt recovery upgrading tracked server room adapters.
  - Live Redis `RedisIoAdapter` fallback/connect checks (`queue-redis.integration.spec.ts: 2 passed`) and live BullMQ retry-exhaustion shutdown drain (`telemetry-pipeline-e2e.integration.spec.ts: 4 passed`) passed in CI Run `48624932344`.
- **Remaining Risks:** Multi-node horizontal API fanout while running in single-node `'memory-fallback'` during an active Redis outage cannot relay WebSocket events across instances until background Redis recovery connects; distributed `@nestjs/throttler` storage remains Phase M (`M-04`).
- **Final Status:** **`FIXED`** (Unit shutdown/sanitization/fallback/recovery tests and live CI Redis/BullMQ verification completed).

---

### 5. `ST1-05` — Offline Device Alert Reliability (Severity: `LOW`)
- **Original Problem:** `MaintenanceSweeperWorker.sweepOfflineDevices()` updated `gpsDevice.connectionStatus = OFFLINE` inside `runInTenantTransaction` and then called `alertsService.createOrDeduplicate()` **after** the transaction committed. A transient failure during alert creation left the device persisted as `OFFLINE`, causing subsequent sweeps (`WHERE connectionStatus IN ['ONLINE', 'STALE']`) to skip it permanently.
- **Root Cause:** Split transaction boundary between `gpsDevice` status mutation and `Alert` creation without passing caller `tx` context.
- **Files Modified:**
  - [apps/api/src/alerts/alerts.service.ts](./apps/api/src/alerts/alerts.service.ts)
  - [apps/api/src/queues/maintenance-sweeper.worker.ts](./apps/api/src/queues/maintenance-sweeper.worker.ts)
  - [apps/api/test/queues/queues-and-sweepers.spec.ts](./apps/api/test/queues/queues-and-sweepers.spec.ts)
  - [apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts](./apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts)
- **Technical Solution:** Extended `AlertsService.createOrDeduplicate(input, tx?)` to accept an optional `Prisma.TransactionClient` while retaining backward-compatible standalone `runInTenantTransaction` execution when `tx` is omitted. Moved `createOrDeduplicate(..., tx)` inside `MaintenanceSweeperWorker`'s tenant transaction alongside `gpsDevice.update` and `vehicleLocation.updateMany`, and accumulated return counters strictly post-commit. Consequently, any transient alert error rolls back `gpsDevice.connectionStatus` to `ONLINE`/`STALE`, ensuring automatic retry on BullMQ retry / next sweeper tick without breaking alert resolution deduplication semantics.
- **Tests Performed & Results:**
  - Unit tests (`queues-and-sweepers.spec.ts` `ST1-05` & sweeper suite, passed): verified `tx` propagation into `createOrDeduplicate(..., tx)`, rollback keeping `connectionStatus === STALE` when `createOrDeduplicate` throws, and atomic `OFFLINE` + alert creation on subsequent sweep.
  - Real PostgreSQL rollback & recovery check (`telemetry-pipeline-e2e.integration.spec.ts: 4 passed` in CI Run `48624932344`).
- **Remaining Risks:** Historical `gps_devices` rows that had transitioned to `OFFLINE` prior to this fix would only re-trigger if a packet is received or operator resolves manually; new transitions remain strictly atomic.
- **Final Status:** **`FIXED`** (Atomic caller `tx` wiring, unit tests, and live CI PostgreSQL rollback/recovery verification completed).

---

### 6. `ST1-06` — Genuine End-to-End Integration Testing (Severity: `LOW`)
- **Original Problem:** `queue-redis.integration.spec.ts` exercised Redis/BullMQ against mocked `PrismaService` (`mockPrisma`), leaving combined PostgreSQL + PostGIS + Redis retry exhaustion -> DLQ creation -> dead-letter concurrency replay -> duplicate packet collision untested end-to-end.
- **Root Cause:** Absence of a combined `RUN_DB_INTEGRATION_TESTS=true && RUN_REDIS_INTEGRATION_TESTS=true` E2E integration suite using real dual PostgreSQL roles and isolated BullMQ prefixes.
- **Files Modified / Created:**
  - [apps/api/src/queues/queue.config.ts](./apps/api/src/queues/queue.config.ts) (`queuePrefix?: string` for parallel CI Redis queue isolation)
  - [apps/api/src/queues/telemetry-queue.service.ts](./apps/api/src/queues/telemetry-queue.service.ts)
  - [apps/api/src/queues/telemetry-ingest.worker.ts](./apps/api/src/queues/telemetry-ingest.worker.ts)
  - [apps/api/src/queues/maintenance-sweeper.worker.ts](./apps/api/src/queues/maintenance-sweeper.worker.ts)
  - [apps/api/test/integration/queue-redis.integration.spec.ts](./apps/api/test/integration/queue-redis.integration.spec.ts)
  - [apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts](./apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts) (Created)
  - [.github/workflows/ci.yml](./.github/workflows/ci.yml) (Updated CI Step 14 with Vitest JSON zero-skip gate requiring `passed >= 17` & `skipped === 0`)
- **Technical Solution:** Authored genuine end-to-end suite [telemetry-pipeline-e2e.integration.spec.ts](./apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts) using real `PrismaService` (`fleetos_app` + `fleetos_auth`), real PostgreSQL 16 + PostGIS triggers, real `RedisService`, real `TelemetryQueueService`, real `TelemetryIngestWorker`, real `MaintenanceSweeperWorker`, real `AlertsService`, real `AuditService`, real `GeofencesService`, and real `GpsService` with zero Prisma or Redis mocks. Updated `queue-redis.integration.spec.ts` to test `getQueueStatus` tenant vs super-admin scoping, `createMany skipDuplicates`, and `RedisIoAdapter` unreachable fallback with isolated `queuePrefix`. Enforced zero-skip CI integration verification inside `.github/workflows/ci.yml`.
- **Tests Performed & Results:**
  - Locally on Windows host (without Docker/PostgreSQL/Redis): TypeScript/discovery pass; `17` live integration specs skipped locally (`4` files).
  - **Live CI Execution (`48624932344` on `789f877`, `postgis/postgis:16-3.4` + `redis:7-alpine`, `RUN_DB_INTEGRATION_TESTS=true`, `RUN_REDIS_INTEGRATION_TESTS=true`):** Directly verified via `/check-runs/149432952818/annotations`: `total=17 passed=17 failed=0 skipped=0 todo=0` (`postgis-spatial.integration.spec.ts: 3 passed, 0 non-passed`, `queue-redis.integration.spec.ts: 2 passed, 0 non-passed`, `telemetry-pipeline-e2e.integration.spec.ts: 4 passed, 0 non-passed`, `tenant-rls.integration.spec.ts: 8 passed, 0 non-passed`).
- **Remaining Risks:** Live integration execution depends on CI containers (`postgis/postgis:16-3.4` + `redis:7-alpine`) until local Docker Desktop / PostgreSQL+PostGIS + Redis is installed on developer Windows host (`B-12`).
- **Final Status:** **`FIXED`** (Genuine zero-mock PG+PostGIS+Redis integration suite implemented, zero-skip gate enforced, and `17/17` live CI tests verified).
