# FleetOS — Phase C Final Technical Audit (`C-01` – `C-21`)

**Audit Date:** 2026-12-09  
**Audited Code & Test Baseline Commit:** `69bc6477494c83840732917c2dbc6a44d795cdad` (`fix(web): eliminate global telemetry timestamp interference and stale snapshot resurrection for C-19`)  
**Audited Repository `HEAD` at Verification Start:** `75ba447afc3e5ebb31ec91612aac4d108e29149d` (`docs(phase-c): reconcile C-19 final remediation, CI 48230297702, and test metrics`)  
**Phase C Owner Acceptance Recommendation:** **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE`** *(Awaiting explicit Project Owner approval; Phase D remains **NOT STARTED / NOT IMPLEMENTED / NOT AUTHORIZED**)*  

---

## 1. Repository & Commit Lineage Verification

1. **Commit Comparison (`69bc647` vs `75ba447`):**
   - `git rev-parse HEAD` before final report generation returned `75ba447afc3e5ebb31ec91612aac4d108e29149d` (1 commit ahead of `69bc6477494c83840732917c2dbc6a44d795cdad`).
   - `git diff 69bc647..75ba447 --stat` modified **only 18 markdown documentation files** (`+111/-100` lines); **zero application code, migration, or automated test files** changed after `69bc647`.
   - Both commits passed all 18 steps on GitHub Actions (`ubuntu-latest` + `postgis/postgis:16-3.4`):
     - Code/test commit `69bc647`: CI Run `48230297702` (`run_number: 18`, Job `148052152986`, `2026-12-09T04:40:54Z`–`04:43:31Z`, `completed / success`).
     - Documentation baseline commit `75ba447`: CI Run `48231635852` (`run_number: 19`, Job `148056654965`, `2026-12-09T04:51:41Z`–`04:54:16Z`, `completed / success`).
   - Unstaged pre-existing local file `apps/api/tsconfig.build.json` was left unmodified and excluded from commits.

---

## 2. Source Code Audit Findings (`C-01` – `C-21`)

### 2.1 `C-19` — Telemetry Cache Integrity (`apps/web/src/lib/telemetry-state.ts`, `apps/web/src/app/live-tracking/page.tsx`)
Direct inspection of `apps/web/src/lib/telemetry-state.ts` (715 lines) and `live-tracking/page.tsx` confirms:
- **Hard Cache Bounds:** `MAX_CACHED_TELEMETRY_ENTRIES = 500` and `MAX_HIGH_WATER_TIMESTAMP_ENTRIES = 2000` are strictly enforced via `recordCachedTelemetry()`, `recordTimestamp()`, `evictOneCacheEntry()`, `evictOneTimestampEntry()`, and `enforceLimits()` with zero active-vehicle capacity bypasses.
- **No Unbounded Auxiliary Structures:** Both `activeVehicleIds` (`Set`) and global cross-vehicle watermarks (`retiredFloorMs`, `retiredTimestampFloorMs`) have been removed cleanly. Only two hard-bounded LRU `Map` instances (`latestTimestamps`, `cachedRealtime`) and O(1) scalar counters (`activeCount`, `evictionCount`, `exitRevision`, `organizationEpoch`) are retained.
- **No Global Cross-Vehicle Timestamp Interference:** `reconcileRealtimeTelemetryUpdate()` computes `maxKnownTs` strictly per `vehicleId` (`Math.max(recordedHighWater, existingItemTs)`). Newer timestamps on Vehicle A never reject valid earlier timestamps (`11:00 < 12:00`) for unrelated Vehicle B or brand-new vehicles.
- **No Stale HTTP Snapshot Resurrection After Double Eviction:** `TelemetryRetentionStore.beginSnapshotRequest()` captures `SnapshotRequestToken { organizationEpoch, exitRevision }`. Every `removed_left_viewport` increments `exitRevision`. `mergeSnapshotWithMeta()` compares `token.exitRevision < this.exitRevision` (`supersededByExit`) and sets `excludeUnconfirmedAdditions: true` in `mergeSnapshotWithCachedRealtime()`, blocking pre-exit HTTP snapshots from re-adding unconfirmed exited vehicles absent from both caches while queuing a single follow-up convergence refresh via `queuedSilentRefreshRef` in `LiveTrackingPage.loadSnapshot()`.
- **Organization Switch Cleanup:** `TelemetryRetentionStore.clear()` clears `latestTimestamps` and `cachedRealtime`, resets `activeCount`, `evictionCount`, `exitRevision`, and increments `organizationEpoch` so any pre-switch in-flight HTTP response returns `{ staleOrganizationEpoch: true }` and aborts safely.
- **Verified Tests:**
  - `telemetry-state.spec.ts` (`9/9` PASS), including `2,400`-vehicle default-cap test, `2,500`-packet outside-viewport non-retention test, and deterministic small-cap `{ maxCachedEntries: 2, maxTimestampEntries: 3 }` double-eviction test.
  - `LiveTrackingViewportLifecycle.spec.tsx` (`6/6` PASS under React `<StrictMode>`), driving real `<LiveTrackingPage />` state/DOM transitions with held in-flight HTTP #1, `veh-A` exit, `P1..P4` cache eviction, zero DOM resurrection, auto HTTP #2 convergence, earlier unrelated `veh-B` update, and delayed out-of-order `veh-P2` exit.

### 2.2 `C-20` — WebSocket Organization Validation (`apps/web/src/lib/telemetry-state.ts`, `apps/web/src/app/live-tracking/page.tsx`, `apps/api/src/gps/telemetry.gateway.ts`)
Direct inspection confirms defense-in-depth at both backend and frontend boundaries:
- **Backend Authoritative Boundary (`TelemetryGateway`):** `handleConnection` verifies JWT signature and claims (`tokenType === 'access'`, `sub`, `sid`, `orgId`), active DB session via restricted `fleetos_auth` (`verifyAccessSessionById` matching `activeOrganizationId === claims.orgId`, unrevoked, unexpired, active user), active membership & non-suspended organization inside RLS transaction, and explicit `PermissionCode.TELEMETRY_READ` permission; binds `client.data.organizationId` and joins only `org:${activeOrganizationId}`. `handleSubscribeRequest` disconnects and throws `WsException` on cross-tenant `organizationId`; `broadcastTelemetry` guards blank org IDs and emits `{ ...telemetry, organizationId }` exclusively to `org:${organizationId}`.
- **Frontend Client Boundary (`reconcileRealtimeTelemetryUpdate` & `handleTelemetryUpdate`):** Validates `update && typeof update === 'object'`, `isValidOrganizationId(value)` (`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`), `UUID_REGEX` format parity when `expectedOrganizationId` is UUID-formatted, and strict `incomingOrgRaw === expectedOrg` **before** modifying vehicle arrays, `cachedRealtime`, `latestTimestamps`, playback state, or scheduling viewport refreshes (`handleTelemetryUpdate` also verifies `activeOrgIdRef.current === orgId`).

### 2.3 Core Phase C Implementation (`C-01` – `C-18`)
- `apps/web/package.json` (`maplibre-gl: ^6.21.0`, `sync:maplibre-worker`, `smoke:maplibre`), `apps/web/src/components/map/FleetMapPanel.tsx` (cluster layers, DOM-safe popups, resize/error/cleanup lifecycle), and `packages/map-core/src/index.ts` (externalized style/tile URL resolution + secret URL guard + RFC 7946 GeoJSON builders) implement genuine WebGL mapping without SVG fallbacks or leaked secrets.
- `apps/api/prisma/migrations/20261207000001_postgis_spatial_infrastructure/migration.sql` provisions `postgis`, SRID `4326` geometry columns, auto-sync triggers (`no dual-source coordinate drift`), and 5 `USING GIST` indexes; `SpatialQueryService` and `GeofencesService` execute inside `runInTenantTransaction` (`fleetos_app` with `FORCE RLS`).

### 2.4 Phase D Restriction Audit
- Inspected `apps/api/package.json` (`50` lines) and monorepo scripts: `bullmq`, `ioredis`, custom GPS hardware TCP/UDP/MQTT ingestion servers, and commercial OEM adapters are **NOT installed and NOT implemented**. Phase D remains **NOT STARTED / NOT IMPLEMENTED / NOT AUTHORIZED**.

---

## 3. Documentation Discrepancies Identified & Fixed

1. **`MASTER_ISSUE_REGISTER.md` Status Taxonomy Violations & Malformed Row `C-21`:**
   - Rows `C-14`, `C-15`, `C-16`, `C-17`, `C-19`, `C-20` previously used custom status `Verified resolved`, rows `C-18` and `C-21` used custom status `Documentation reconciled`, and `C-09` appended `*(Unit/Component/CI)*` inside the Status cell. All Phase C statuses (`C-01`–`C-21`) have been normalized strictly to the allowed enum **`VERIFIED`**.
   - Line 73 (`C-21`) contained a duplicated row prefix (`| **C-21** | C | ... | **Documentation reconciled** | | **C-21** | C | ...`) from an earlier edit; this malformed table row has been repaired into a single valid row.
   - Closure subsections `C-14`–`C-17` previously cited older historical unit/smoke numbers (`4/4`, `5/5`, `57/57`, `65/65`, Run `48096585128` only) instead of incorporating current `6/6`, `9/9`, `68/68` OSM, `67/67` PNG, and Runs `48230297702`/`48231635852`. Fixed across `MASTER_ISSUE_REGISTER.md` and Phase C reports.
2. **Smoke Metric & Minor Text Alignment:**
   - Re-executed `npm.cmd run smoke:maplibre` against `75ba447`: external OSM returned `68/68` tiles (`filteredSocketErrors: 3`) and local PNG fixture returned `67/67` tiles (`filteredSocketErrors: 4`), updated cleanly across status/testing reports alongside CI Run `48231635852`.
   - Updated `PHASE_C_FINAL_REMEDIATION_REPORT.md` minor range note (`filteredSocketErrors: 3–4` -> `filteredSocketErrors: 3–5`).

---

## 4. Verification Classification & Executed Check Totals

| Verification Category | Exact Scope & Result |
|---|---|
| **Implemented** | `C-01`–`C-21` complete across `@fleetos/api`, `@fleetos/web`, `@fleetos/map-core`, `@fleetos/shared-types`, PostGIS migration `20261207000001`, rollback SQL `infra/scripts/rollback-postgis-phase-c.sql`, and WebGL worker/smoke scripts. |
| **Unit-Tested** | **PASS (`0`)** locally (`npm.cmd test`): **`79 passed`** across `24` active test files (`@fleetos/api` `58 passed`, `@fleetos/web` `18 passed`, `@fleetos/map-core` `3 passed`), plus `typecheck` (`5/5` pass), `lint` (`0` errors/warnings), `prisma:validate` (`0`), and `build` (`4/4` packages, `22/22` Next routes). |
| **Integration-Tested** | **Local Host: `10 skipped` — `NOT VERIFIED locally`** (`postgis-spatial.integration.spec.ts` `3 skipped`, `tenant-rls.integration.spec.ts` `7 skipped`; `docker`, `psql`, `redis-server` absent on local Windows host). **CI Container (`postgis/postgis:16-3.4`): PASS** (`npm run test:rls` executed Step `14` cleanly in Runs `48230297702` and `48231635852`). |
| **Browser-Tested** | **PASS (`0`, outside Windows sandbox, Edge WebGL 2.0 against `next start`):** External OSM (`68/68` HTTP `200`, WebGL 2.0, worker `200` `524,030` bytes, zoom `13.61 -> 15.6`, pan delta `0.001952`, resize `630 -> 755`, `/alerts` cleanup `hasMapCanvas: false`, `0` uncaught/non-tile errors, `filteredSocketErrors: 3`) and Fixture PNG (`67/67` HTTP `200`, pan delta `0.00193`, `0` uncaught/non-tile errors, `filteredSocketErrors: 4`). |
| **CI-Verified** | **PASS (`completed / success`):** Code commit `69bc647` Run `48230297702` (`18/18` steps) and Docs commit `75ba447` Run `48231635852` (`18/18` steps), executing build, Vitest unit tests, headless Chrome `smoke:maplibre` (`FLEETOS_SMOKE_LOCAL_TILES=true`), and live PostGIS `test:rls` Step `14`. |
| **Not Verified** | 1. Local execution of the `10` PostGIS/RLS integration tests without Docker/Postgres on Windows.<br>2. Unauthenticated GitHub REST `/actions/runs/{id}/logs` raw console text (`HTTP 403`; verified via `/actions/runs/{id}/jobs`).<br>3. Unmocked live full-stack browser E2E (`smoke:maplibre` uses deterministic CDP `Fetch` mocks; full unmocked E2E is Phase L).<br>4. Phases D–M (`D-01`–`M-06`) — **NOT STARTED**. |
