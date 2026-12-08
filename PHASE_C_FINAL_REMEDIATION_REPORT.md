# FleetOS — Phase C Final Remediation Report (`C-14` – `C-19`)

**Report Date:** 2026-12-08  
**Branch / Verified Code Commit:** `main` (`5448c6a5139afaa16947cec9213d01367f394087`)  
**Verified Live CI Run:** GitHub Actions `FleetOS CI` Run `48096585128` (Run `#12`, Job `147584242304`, `completed / success`, Steps `1`–`14` & `26`–`29`, `postgis/postgis:16-3.4`)  
**Acceptance Recommendation:** **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**  
*(Phase D — Redis/BullMQ queue workers & commercial OEM GPS adapters — remains unstarted awaiting explicit Project Owner sign-off.)*

---

## 1. Executive Summary of Remediated Issues (`C-14` – `C-19`)

This final settlement consolidated and verified all six remaining Phase C remediation items without beginning Phase D:

- **`C-14` (WebSocket Lifecycle Stability — `Verified resolved`):** Decoupled the Socket.IO `/telemetry` connection `useEffect` in `apps/web/src/app/live-tracking/page.tsx` from viewport bounds/mode state, binding strictly to `[commitVehicles, session?.accessToken, session?.activeOrganization.id]`. Listener cleanup unregisters named handlers (`socket.off`/`io.off`), handles expired `connect_error` JWT failures cleanly, preserves the mounted WebGL canvas across silent token rotation, and isolates organization switches.
- **`C-15` (Viewport Membership & Metadata Reconciliation — `Verified resolved`):** Tagged backend `telemetry:update` frames with `organizationId` in `TelemetryGateway`, implemented deterministic membership reconciliation (`reconcileRealtimeTelemetryUpdate`, `mergeSnapshotWithCachedRealtime`), evicted exited viewport vehicles immediately with monotonic high-water timestamp guards, coalesced `350ms` debounced `/gps/spatial/viewport` enrichment fetches without fabrication, and preserved visible state on API failures.
- **`C-16` (Pure React State Transitions — `Verified resolved`):** Eliminated impure mutations, ref/cache updates, timers, and nested state triggers inside React setters (`setVehicles`, `setPlayback`, `setPlaybackIndex`) via `commitVehicles`, `commitPlayback`, and `commitPlaybackIndex` helpers verified under `<React.StrictMode>`, and stabilized `setAssignVehicleId` in `apps/web/src/app/geofencing/page.tsx`.
- **`C-17` (Reproducible 18-Check MapLibre WebGL Smoke & Responsive Audit — `Verified resolved`):** Exposed non-invasive `data-testid="fleet-map-container"` runtime dataset metrics (`mapLoaded`, `sourcesLoaded`, `layersLoaded`, `mapCenter`, `mapZoom`, `mapResizeCount`, `vehicleCount`, `geofenceCount`, `routePointCount`) in `FleetMapPanel.tsx`, upgraded `apps/web/scripts/smoke-maplibre-browser.mjs` to 18 checks (plus `--presentation-audit` across all `17` desktop and `4` mobile routes), documented procedures in [docs/MAPLIBRE_BROWSER_TESTING.md](./docs/MAPLIBRE_BROWSER_TESTING.md), and passed CI Step `13` (`48096585128`).
- **`C-18` (Documentation Reconciliation — `Documentation reconciled`):** Removed all premature `PHASE C ACCEPTED` wording, standardized **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**, synchronized `C-14`–`C-19` evidence across `MASTER_ISSUE_REGISTER.md` and project `.md` reports, and published this remediation report.
- **`C-19` (Bounded Telemetry & Timestamp Retention — `Verified resolved`):** Added `TelemetryRetentionStore` (`createTelemetryRetentionStore`, `MAX_CACHED_TELEMETRY_ENTRIES = 500`, `MAX_HIGH_WATER_TIMESTAMP_ENTRIES = 2000`) in `apps/web/src/lib/telemetry-state.ts`, pinning active vehicles, applying LRU eviction to inactive exited vehicles via safe ES6 `Map` array snapshots, enforcing a monotonic `retiredFloorMs` watermark so pre-exit delayed packets cannot resurrect retired vehicles, pruning settled exits on `mergeSnapshot`, and resetting cleanly on org switch or missing token.

---

## 2. Root Causes, Technical Solutions & Files Modified

| Issue | Root Cause | Implemented Technical Solution | Modified / Added Files |
|---|---|---|---|
| **C-14** | `loadSnapshot` depended on `viewportBounds`/`viewportMode`, causing the Socket.IO `useEffect` to tear down and reconnect on map pan/zoom. | Stored viewport state/callbacks in refs (`viewportBoundsRef`, `viewportModeRef`, `loadSnapshotRef`, `scheduleDebouncedRefreshRef`, `apiCallRef`), restricted `useEffect` deps cleanly, unregistered listeners (`socket.off`/`io.off`), disconnected once on `connect_error` JWT expiry, and reset state on org change. | `apps/web/src/app/live-tracking/page.tsx`, `apps/web/src/components/map/FleetMapPanel.tsx`, `packages/map-core/src/index.ts` |
| **C-15** | Viewport WS messages lacked `organizationId` tags and deterministic add/remove/stale/coalesced enrichment logic. | Added `organizationId` to `NormalizedTelemetry` and `TelemetryGateway` emissions, implemented `reconcileRealtimeTelemetryUpdate` & `mergeSnapshotWithCachedRealtime`, and wired `350ms` debounced/coalesced viewport fetches + API error preservation. | `packages/shared-types/src/index.ts`, `apps/api/src/gps/telemetry.gateway.ts`, `apps/api/test/gps/telemetry-gateway.spec.ts`, `apps/web/src/lib/telemetry-state.ts`, `apps/web/src/app/live-tracking/page.tsx` |
| **C-16** | React state updaters mutated external caches/refs and scheduled timers inside updater functions (violating StrictMode purity); geofencing double-loaded initial selection. | Extracted `commitVehicles`, `commitPlayback`, `commitPlaybackIndex` outside setters and replaced `setAssignVehicleId` initialization with `(prev) => prev \|\| v[0]!.vehicleId`. | `apps/web/src/app/live-tracking/page.tsx`, `apps/web/src/app/geofencing/page.tsx` |
| **C-17** | Existing browser check lacked pan/resize/unmount checks, dataset observability, full 17-route layout auditing, and documentation. | Added `data-testid="fleet-map-container"` runtime dataset attributes in `FleetMapPanel.tsx`; upgraded `smoke-maplibre-browser.mjs` to 18 checks + `--presentation-audit` (all `17` desktop + `4` mobile routes with `ReportResponse` / `SubscriptionEntitlementsView` fixtures & `Invalid InterceptionId` guard); authored `docs/MAPLIBRE_BROWSER_TESTING.md`. | `apps/web/src/components/map/FleetMapPanel.tsx`, `apps/web/scripts/smoke-maplibre-browser.mjs`, `docs/MAPLIBRE_BROWSER_TESTING.md`, `apps/web/package.json`, `package.json`, `.github/workflows/ci.yml` |
| **C-18** | Prior docs held older test counts (`71`), earlier CI run IDs, and premature `PHASE C ACCEPTED` wording instead of owner-gated approval language. | Reconciled register, status, acceptance, testing, roadmap, design, implementation, changelog, TODO, README, archival notices, and authored `PHASE_C_FINAL_REMEDIATION_REPORT.md`. | `MASTER_ISSUE_REGISTER.md`, `PHASE_C_*`, `PROJECT_STATUS.md`, `TESTING_AND_VERIFICATION_REPORT.md`, `DEVELOPMENT_ROADMAP.md`, `REALTIME_TRACKING_DESIGN.md`, `MAPLIBRE_IMPLEMENTATION.md`, `README.md`, `CHANGELOG.md`, `TODO.md`, archival headers |
| **C-19** | `cachedRealtime` and `latestTimestamps` grew unboundedly across long-lived streaming sessions, and naive map deletion during iteration can skip entries. | Created `TelemetryRetentionStore` (`500` cached entries, `2000` high-water timestamps), ignored unknown outside-viewport packets, pinned active vehicles, evicted oldest exited vehicles via snapshot arrays, enforced monotonic `retiredFloorMs` against delayed packet resurrection, pruned exited entries on snapshot merge, and cleared on org switch or missing token. | `apps/web/src/lib/telemetry-state.ts`, `apps/web/src/app/live-tracking/page.tsx`, `apps/web/test/telemetry-state.spec.ts`, `apps/web/test/LiveTrackingViewportLifecycle.spec.tsx` |

---

## 3. Executed Checks & Exact Counts

### Local Monorepo Suite (`d:\antigravity\upgrade convoy fleet`, post-code-edit `5448c6a`)

| Check | Command | Exit Code | Passed / Failed / Skipped | Scope & Notes |
|---|---|---|---|---|
| **Typecheck (5/5)** | `npm.cmd run typecheck` | `0` | 5/5 workspaces PASS | `@fleetos/api`, `@fleetos/web`, `@fleetos/mobile`, `@fleetos/map-core`, `@fleetos/shared-types`. |
| **ESLint (`api` + `web`)** | `npm.cmd run lint` | `0` | 0 errors / 0 warnings | Clean lint across `@fleetos/api` & `@fleetos/web`. |
| **Prisma Validate** | `npm.cmd run prisma:validate --workspace @fleetos/api` | `0` | PASS | Core + PostGIS `Unsupported("geometry(...)")` schema validated. |
| **Production Build** | `npm.cmd run build` | `0` | 4/4 packages PASS (`22/22` Next routes) | `nest build`, `next build` + `sync:maplibre-worker`, `map-core`, `shared-types`. |
| **Monorepo Vitest (`npm test`)** | `npm.cmd test` | `0` | **`24 passed \| 2 skipped` (`26` files), `73 passed \| 10 skipped` (`83` tests), `0` failed** | `@fleetos/api`: `19 passed \| 2 skipped` files (`58 passed \| 10 skipped` tests; `tenant-rls` `7` + `postgis-spatial` `3` skip locally without Docker/Postgres); `@fleetos/web`: `4 passed` files (`12 passed` tests, including `telemetry-state.spec.ts` `5/5`, `LiveTrackingViewportLifecycle.spec.tsx` `4/4`, `FleetMapPanel.spec.tsx` `2/2`, `LiveTrackingPlayback.spec.tsx` `1/1`); `@fleetos/map-core`: `1 passed` file (`3 passed` tests). |

### Browser Verification & Presentation Audit (`apps/web/scripts/smoke-maplibre-browser.mjs`)

- **Host & Browser Environment:** Windows host (`d:\antigravity\upgrade convoy fleet`), production Next.js server (`next start`, `apps/web`), headless Edge CDP with SwiftShader/WebGL (`WebGL 2.0`), worker asset `maplibre-gl-worker.mjs` served HTTP `200` (`524,030` bytes).
- **Run 1 — External OSM Mode (`npm.cmd run smoke:maplibre`, `localTiles: false`):**
  - **Exit Code:** `0` (`PASS`, 18 checks verified).
  - **Tile & WebGL Checks:** `57/57` external OpenStreetMap tiles HTTP `200`, `tileFailedCount: 0`, WebGL `2.0` context verified, all `5` GeoJSON sources and `11` MapLibre layers active.
  - **Interactive / Spatial / Cleanup Checks:** Popup (`MH12-REAL-1`, `Asha Patil`, `JNPT Port → Bhiwandi Hub`), route playback `2.85 km`, zoom scale transition (`500 m -> 100 m`, `mapZoom: 13.61 -> 15.61`), pan geographic center movement (`centerMovedDelta: 0.001957 > 0.0005`), container resize (`ResizeObserver`, width `630 -> 755`, `mapResizeCount: 2 -> 3`), and navigation unmount cleanup on `/alerts` (`hasMapCanvas: false`).
  - **Errors:** `uncaughtErrors: []`, `nonTileConsoleErrors: []`, `filteredSocketErrors: 4` (expected WS connection warnings against mocked offline backend).
- **Run 2 — Offline Fixture PNG & Full Presentation Audit (`FLEETOS_SMOKE_LOCAL_TILES=true` + `FLEETOS_PRESENTATION_AUDIT=true`):**
  - **Exit Code:** `0` (`PASS`).
  - **Tile & Layout Checks:** `65/65` local PNG fixture tiles HTTP `200` (`tileFailedCount: 0`), all `17` desktop routes (`1280x900`) and `4` mobile routes (`390x844`) rendered with `hasHeading: true` and zero horizontal overflow (`overflowPx: 0`).
  - **Errors:** `uncaughtErrors: []`, `nonTileConsoleErrors: []`, `filteredSocketErrors: 6`.

### GitHub Actions Live CI Verification (`48096585128`)

- **Workflow / Run:** `FleetOS CI`, Run ID `48096585128`, Run `#12`, Commit `5448c6a5139afaa16947cec9213d01367f394087`, Job `147584242304`, `2026-12-08T15:41:10Z`–`15:43:53Z` — **`completed / success`**.
- **Steps Verified (`1`–`14` & `26`–`29`):** Includes Step `11` (`build` + `sync:maplibre-worker`), Step `12` (`npm test` unit/security/state suite including `C-19`), Step `13` (`FLEETOS_SMOKE_LOCAL_TILES=true npm run smoke:maplibre` on Ubuntu headless Chrome WebGL), and Step `14` (`npm run test:rls` across all `10` live DB integration tests on `postgis/postgis:16-3.4`).
- **CI API Note:** Unauthenticated GitHub REST `/actions/runs/{id}/logs` returns `HTTP 403 Must have admin rights to Repository.` (`artifacts_count: 0`), so remote CI evidence uses `/actions/runs/{id}/jobs` step outcomes paired with full local execution outputs.

---

## 4. Remaining Limitations

1. **Local Windows Host Services:** `docker`, `psql`, and `redis-server` are absent on the Windows development workstation; PostgreSQL 16 + PostGIS 3.4 RLS & spatial integration tests execute inside GitHub Actions CI (`postgis/postgis:16-3.4`).
2. **Browser Smoke Mock Harness vs Live Stack:** `smoke:maplibre` exercises production compiled Next.js UI + real WebGL MapLibre rendering + real raster tiles using controlled mock auth/API responses (without live Socket.IO `/telemetry` backend sockets, accounted in `filteredSocketErrors`).
3. **Unstarted Future Scope (`Phases D–M`):** Redis/BullMQ queue workers, commercial OEM GPS adapters, private S3/MinIO uploads, SMTP notifications, full Playwright E2E, load benchmarks, multi-node Redis WS adapter, and backup/restore drills remain deferred by design until explicit Project Owner acceptance of Phase C.

---

## 5. Final Decision & Acceptance Status

**`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**
