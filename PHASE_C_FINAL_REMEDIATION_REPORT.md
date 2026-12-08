# FleetOS — Phase C Final Remediation Report (`C-19` – `C-21`)

**Report Date:** 2026-12-08  
**Branch / Verified Code & Test Commit:** `main` (`9745f29308ad2f2b880def53a301b68b91db8105`)  
**Verified Live CI Run:** GitHub Actions `FleetOS CI` Run `48120131310` (Run `#16`, Job `147668139985`, `2026-12-08T17:35:35Z`–`17:38:27Z`, `completed / success` across all Steps `1`–`14` & `26`–`29`, `postgis/postgis:16-3.4`)  
**Final Acceptance Recommendation:** **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**  
*(Phase D — Redis/BullMQ queue workers & commercial OEM GPS adapters — remains unstarted awaiting explicit Project Owner sign-off.)*

---

## 1. C-19 Implementation Details — Hard Telemetry Cache Bounds & Eviction Integrity

- **Problem Description:**
  1. `TelemetryRetentionStore.evictInactiveOverCapacity()` previously skipped evicting active vehicles (`if (this.activeVehicleIds.has(key)) continue`), allowing both `cachedRealtime` (>500) and `latestTimestamps` (>2,000) to bypass configured limits in large active fleets.
  2. When a known vehicle exited the viewport, got evicted from the 500-cap telemetry cache while its newer timestamp remained in `latestTimestamps`, a slow in-flight HTTP snapshot could re-introduce the exited vehicle from stale DB coordinates.
- **Implemented Correction (`apps/web/src/lib/telemetry-state.ts`, `apps/web/src/app/live-tracking/page.tsx`):**
  1. Enforced unconditional hard limits across all entries (`cachedRealtime.size <= 500`, `latestTimestamps.size <= 2,000`) before and after every insertion (`recordCachedTelemetry`, `recordTimestamp`, `enforceLimits`).
  2. Deterministic 2-tier LRU eviction (`evictOneCacheEntry`, `evictOneTimestampEntry`): evict inactive (`!activeVehicleIds.has(key)`) entries oldest-first, then evict oldest remaining entries unconditionally until strictly within capacity.
  3. Preserved accurate reconciliation & staleness protection across eviction:
     - Active vehicle latest telemetry on `vehiclesRef.current` prevents stale WS packets (`existingItemTs`) from regressing even after timestamp cache eviction, and `currentVehicles: vehiclesRef.current` prevents delayed HTTP snapshots from overwriting fresher active UI positions.
     - `knownLatestTimestamps` lookup in `mergeSnapshotWithCachedRealtime()` drops slow in-flight viewport snapshot entries when an exited vehicle's high-water timestamp is strictly newer (`knownHighWater > fetchedTs`), preventing stale resurrection even after 500-cap cache eviction while allowing genuine newer re-entry (`> knownHighWater`).
     - Settled WS deltas (`fetchedTs >= cachedTs`) and omitted exits prune immediately on `mergeSnapshot()`, and snapshot timestamps ingest in ascending chronological order.
     - Unknown outside-viewport packets (`ignored_outside_viewport`) allocate zero cache/timestamp slots, and `clear()` resets all state on org switch or missing session.
- **C-19 Test Names & Execution Results (`8/8` PASS in `telemetry-state.spec.ts`, `5/5` PASS in `LiveTrackingViewportLifecycle.spec.tsx`):**
  - `telemetry-state.spec.ts`:
    - `'C-19: drops unknown outside-viewport packets without memory growth, preserves exit ordering across bounded LRU eviction, and clears on tenant switch'` — PASS
    - `'C-19 hard bounds: never exceeds 500 cached or 2,000 high-water entries with >500 and >2,000 active vehicles, handles repeated updates, stale post-eviction events, and snapshot reconciliation'` — PASS
    - `'C-19 viewport exit, cache eviction, and re-entry: prevents stale snapshot resurrection while allowing valid newer re-entry and clearing cleanly on org switch'` — PASS
  - `LiveTrackingViewportLifecycle.spec.tsx`:
    - `'C-19: handles 1,000 outside-viewport telemetry events without extra fetches, retains known exit ordering, and preserves active vehicles'` — PASS

---

## 2. C-20 Implementation Details — Strict WebSocket Organization Validation

- **Problem Description:** `reconcileRealtimeTelemetryUpdate()` previously only rejected cross-tenant payloads when `update.organizationId` was a non-empty string differing from `expectedOrganizationId`, failing to reject missing (`undefined`), `null`, empty (`""`), whitespace, or invalid-format organization IDs.
- **Implemented Correction (`apps/web/src/lib/telemetry-state.ts`, `apps/web/src/app/live-tracking/page.tsx`, `apps/api/src/gps/telemetry.gateway.ts`):**
  1. Added null/object guard + `isValidOrganizationId()` (`^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$`) + strict `UUID_REGEX` format verification when `expectedOrganizationId` is UUID-formatted.
  2. When `options.expectedOrganizationId !== undefined`, rejects missing, `null`, empty, whitespace, non-string, invalid-format, and mismatched `organizationId` frames (`ignored_invalid_organization` / `ignored_cross_tenant`) **before** touching vehicle state, `cachedRealtime`, `latestTimestamps`, playback state, or scheduling viewport refreshes.
  3. Guarded `handleTelemetryUpdate()` in `apps/web/src/app/live-tracking/page.tsx` with `isValidOrganizationId(orgId)` + `activeOrgIdRef.current === orgId`, guarded blank emissions in `TelemetryGateway.broadcastTelemetry()`, and cleared all tenant state/playback on org switch while preserving backend WS JWT + `TELEMETRY_READ` + `org:<id>` room isolation as the authoritative boundary.
- **C-20 Test Names & Execution Results (`telemetry-state.spec.ts`, `LiveTrackingViewportLifecycle.spec.tsx`, `telemetry-gateway.spec.ts`):**
  - `telemetry-state.spec.ts`: `'C-20: strictly rejects missing, null, empty, invalid-format, and cross-tenant organization IDs before mutating state or caches'` — PASS
  - `LiveTrackingViewportLifecycle.spec.tsx`: `'C-20: preserves playback, vehicle list, and viewport idle state against invalid/missing/cross-org WS events and across org switches'` — PASS
  - `telemetry-gateway.spec.ts`: `'joins authorized org room cleanly, blocks cross-tenant subscribe attempts, and broadcasts strictly to target org room'` — PASS

---

## 3. C-21 Documentation Reconciliation & Status Consistency

Reconciled `PROJECT_STATUS.md`, `PHASE_C_COMPLETION_REPORT.md`, `DEVELOPMENT_ROADMAP.md`, `MASTER_ISSUE_REGISTER.md`, `PHASE_C_ACCEPTANCE_CRITERIA.md`, `PHASE_C_TESTING_REPORT.md`, `TESTING_AND_VERIFICATION_REPORT.md`, `MAPLIBRE_IMPLEMENTATION.md`, `REALTIME_TRACKING_DESIGN.md`, `README.md`, `CHANGELOG.md`, `TODO.md`, archival notices, and this report to:
1. Maintain exact `PROJECT_STATUS.md` date (`2026-12-08`) and **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`** everywhere without claiming Project Owner approval.
2. Record exact problem descriptions, fixes, source files, `it(...)` test names, and results for `C-19`, `C-20`, and `C-21`.
3. Explicitly separate **Implemented**, **Unit-Tested**, **Integration-Tested**, **Browser-Tested**, **CI-Verified**, and **Not Verified** states, and name all 10 locally skipped integration tests without ever marking them passed locally.

---

## 4. Verification Breakdown & Exact Results (Commit `9745f29`)

### Local Host (`d:\antigravity\upgrade convoy fleet`)
- **TypeScript:** `npm.cmd run typecheck` -> **PASS (`0`)**, `5/5` workspaces (`api`, `mobile`, `web`, `map-core`, `shared-types`).
- **ESLint:** `npm.cmd run lint` -> **PASS (`0`)**, `0` errors / `0` warnings across `api` & `web`.
- **Prisma Validate:** `npm.cmd run prisma:validate --workspace @fleetos/api` -> **PASS (`0`)** with transient placeholder `DATABASE_URL` (`P1012` when unset locally due to absent PostgreSQL).
- **Production Build:** `npm.cmd run build` -> **PASS (`0`)**, `nest build`, `sync:maplibre-worker`, `next build` (`22/22` routes), `map-core`, `shared-types`.
- **Vitest (`npm.cmd test`):** **`24 passed | 2 skipped (26)` files**, **`77 passed | 10 skipped (87)` tests**, `0` failed:
  - `@fleetos/api`: `19 passed | 2 skipped (21)` files, **`58 passed | 10 skipped (68)` tests**.
  - `@fleetos/web`: `4 passed (4)` files, **`16 passed (16)` tests**.
  - `@fleetos/map-core`: `1 passed (1)` file, **`3 passed (3)` tests**.
  - **Skipped Locally (`10 skipped` — `NOT VERIFIED locally`):** `apps/api/test/integration/postgis-spatial.integration.spec.ts` (`3 skipped`) and `apps/api/test/integration/tenant-rls.integration.spec.ts` (`7 skipped`), skipped because `RUN_DB_INTEGRATION_TESTS` is unset (`docker` / `psql` / PostgreSQL+PostGIS absent on Windows workstation).
- **Real-Browser MapLibre Smoke (`npm.cmd run smoke:maplibre`, outside Windows sandbox, Edge WebGL 2.0, worker HTTP `200` `524,030` bytes):**
  - **External Tile Provider (`localTiles: false`):** **PASS (`0`)** — `71/71` external OpenStreetMap tiles HTTP `200`, `tileFailedCount: 0`, `5` GeoJSON sources, `11` layers, popup (`MH12-REAL-1`, `Asha Patil`, `JNPT Port → Bhiwandi Hub`), route playback banner, zoom `13.61 -> 15.61` (`500 m -> 100 m`), pan `centerMovedDelta: 0.001952`, resize `630 -> 755` (`mapResizeCount: 2 -> 3`), `/alerts` cleanup `hasMapCanvas: false`, `uncaughtErrors: []`, `nonTileConsoleErrors: []`, `filteredSocketErrors: 4`.
  - **Deterministic Local Fixture (`FLEETOS_SMOKE_LOCAL_TILES=true`):** **PASS (`0`)** — `76/76` PNG tiles HTTP `200`, `tileFailedCount: 0`, pan `centerMovedDelta: 0.001988`, `uncaughtErrors: []`, `nonTileConsoleErrors: []`, `filteredSocketErrors: 3`.

### GitHub Actions Live CI (`48120131310`)
- **Commit SHA:** `9745f29308ad2f2b880def53a301b68b91db8105` (`Run #16`, Job `147668139985`, `2026-12-08T17:35:35Z`–`17:38:27Z`)
- **Overall Result:** **`completed / success`** across all Steps `1`–`14` & `26`–`29` (`ubuntu-latest` + `postgis/postgis:16-3.4`), executing `build`, unit tests, Step `13` (`smoke:maplibre` Ubuntu Chrome WebGL), and Step `14` (`test:rls` across all 10 live DB integration specs). *(Unauthenticated REST `/actions/runs/{id}/logs` returns `HTTP 403`; job step conclusions confirmed via `/actions/runs/{id}/jobs`.)*

---

## 5. Remaining Limitations & Confirmation

1. Local Windows host lacks PostgreSQL/PostGIS/Docker/Redis; live DB RLS & PostGIS spatial integration tests rely on GitHub Actions CI (`postgis/postgis:16-3.4`).
2. `smoke:maplibre` uses mocked CDP `Fetch` auth/REST endpoints (`filteredSocketErrors: 3–4`); full multi-flow unmocked browser E2E belongs to Phase L.
3. **Phase D has not been started.** All Redis/BullMQ, OEM GPS adapters, S3/MinIO, SMTP, E2E, and scaling deliverables (`D-01`–`M-06`) remain unstarted awaiting explicit Project Owner acceptance of Phase C.

**Final Recommendation:** **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**
