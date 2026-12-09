# FleetOS — Phase C Implementation Plan
## MapLibre GL JS, PostGIS Spatial Infrastructure, Live Tracking & Geofencing

**Date:** 2026-12-07  
**Baseline Preserved:** Commit `4f9e9bc98f4de42a31b71c12a2ca4e798c7bba5d` (GitHub Actions Run `47751458291` `success` — dual-role `fleetos_app` vs `fleetos_auth`, `FORCE RLS` across all 25 tenant tables, raw-byte HMAC webhooks, atomic `webhook_receipts` transaction).

---

## 1. Execution Sequence (Strict Part 5 Order)

1. **Repository Audit & Reconciliation** *(Complete)* — Audited `FleetMapPanel.tsx` (`<svg>` placeholder), `@fleetos/map-core` (capabilities stub), `gps.service.ts` / `gps.controller.ts` / `telemetry-processor.service.ts`, `telemetry.gateway.ts` (lacks `TELEMETRY_READ` role check & `claims.orgId` match), `geofences.service.ts` / `geofencing/page.tsx` (JS-only haversine/ray-casting, no polygon creation or editing UI, no map view), and `apps/api/prisma/schema.prisma` (no PostGIS extension or geometry/GiST indexes).
2. **Permanent Register & Planning Docs** *(Complete)* — Created `MASTER_ISSUE_REGISTER.md` (`A-01`–`M-06`), `PHASE_C_IMPLEMENTATION_PLAN.md`, `PHASE_C_ACCEPTANCE_CRITERIA.md`, and Phase C architecture specs.
3. **PostGIS Database Migration (`20261207000001_postgis_spatial_infrastructure`) & Rollback Script (`C-04`, `C-05`)**:
   - Provision `CREATE EXTENSION IF NOT EXISTS "postgis";`.
   - Add SRID `4326` PostGIS columns:
     - `vehicle_locations.geom geometry(Point, 4326)`
     - `telemetry_events.geom geometry(Point, 4326)`
     - `geofences.center_geom geometry(Point, 4326)`
     - `geofences.boundary_geom geometry(Geometry, 4326)`
   - Attach PostgreSQL `BEFORE INSERT OR UPDATE` trigger functions (`fn_sync_vehicle_location_geom`, `fn_sync_telemetry_event_geom`, `fn_sync_geofence_geom`) so scalar `latitude`/`longitude`/`center_lat`/`center_lng`/`radius_meters`/`polygon_json` remain the canonical Prisma input source and PostGIS geometry columns are guaranteed consistent inside every transaction (zero dual-source drift).
   - Backfill existing rows cleanly and add `USING GIST` spatial indexes (`vehicle_locations_geom_gist_idx`, `vehicle_locations_geog_gist_idx`, `telemetry_events_geom_gist_idx`, `geofences_boundary_geom_gist_idx`, `geofences_center_geom_gist_idx`) plus document exact reversible rollback SQL (`infra/scripts/rollback-postgis-phase-c.sql`).
4. **Tenant-Safe PostGIS Spatial Queries & Enriched Telemetry Contracts (`C-06`, `C-07`, `C-10`, `C-12`)**:
   - Create `SpatialQueryService` inside `@fleetos/api` executing all spatial queries strictly via `PrismaService.runInTenantTransaction(organizationId, ...)` as `fleetos_app` with `FORCE RLS`:
     - `findVehiclesInViewport(auth, bbox, limit)` (`&& ST_MakeEnvelope(..., 4326)` + `ST_Intersects`)
     - `findVehiclesNearby(auth, { lat, lng, radiusMeters, limit })` (`ST_DWithin(::geography)` + `ST_Distance`)
     - `findVehiclesByGeofence(auth, geofenceId, filter, limit)` (`ST_DWithin` / `ST_Covers` inside vs outside)
     - `getVehiclePlayback(auth, vehicleId, { from, to, cursorRecordedAt, limit })` (bounded chronological history + `ST_Length` PostGIS geodesic distance)
   - Enrich `LiveVehicleTrackingView` (`packages/shared-types/src/telemetry.ts`) with `vehicleType`, `assignedDriverName`, and `activeTrip` from real relational tables (never fabricating values).
5. **Map Provider Abstraction & GeoJSON Builders (`C-03` in `packages/map-core`)**:
   - Export `resolveMapStyleConfig()` keeping secrets out of frontend bundles, documenting OSM / Mapbox / Google provider attribution and usage limits, and building MapLibre Style v8 configuration + custom `NEXT_PUBLIC_MAP_STYLE_URL` / `NEXT_PUBLIC_MAP_TILE_URL` support.
   - Export GeoJSON builders (`vehiclesToGeoJsonFeatureCollection`, `geofencesToGeoJsonFeatureCollection`, `telemetryHistoryToRouteGeoJson`, `circleGeofenceToPolygonRing`) tested independently in Vitest.
6. **MapLibre GL JS Replacement, Vehicle Markers, Clustering & Popups (`C-01`, `C-02`, `C-08`)**:
   - Add `maplibre-gl` to `apps/web/package.json`.
   - Rewrite `FleetMapPanel.tsx` with `maplibregl.Map`, `NavigationControl`, `ScaleControl`, `ResizeObserver`, WebGL/tile `error` handling + retry UI, full cleanup on unmount (`map.remove()`), GeoJSON clustered source (`cluster: true`) with click-to-zoom cluster expansion, status/simulation color coding, registration labels, XSS-safe DOM popup, geofence layers, and historical route layers.
7. **Authenticated Real-Time WebSocket Hardening & Incremental Marker Sync (`C-09`)**:
   - Harden `TelemetryGateway.handleConnection` to verify `claims.orgId === session.activeOrganizationId`, non-suspended organization, active membership, and explicit `PermissionCode.TELEMETRY_READ`, plus block cross-tenant subscription payloads cleanly.
   - Update `live-tracking/page.tsx` to handle connect/disconnect/reconnect resync and ignore stale/out-of-order `recordedAt` telemetry events.
8. **Historical Route Playback (`C-10`) & PostGIS Geofencing Upgrade (`C-11`)**:
   - Add date/time range filtering, cursor pagination, route polyline rendering, start/end pins, and interactive play/pause/speed/scrub controls on `live-tracking/page.tsx`.
   - Add `PATCH /api/v1/geofences/:id`, PostGIS `ST_Covers`/`ST_DWithin` evaluation with row locks (`FOR UPDATE OF gv`), polygon creation/editing, vehicle assignment UI, and live map preview on `geofencing/page.tsx`.
9. **Multi-Layer Testing & CI Verification (`C-13`)**:
   - `@fleetos/map-core` Vitest unit suite (`map-core.spec.ts`).
   - `@fleetos/web` Vitest + Testing Library + jsdom component suite (`FleetMapPanel.spec.tsx`, playback controls).
   - `@fleetos/api` unit/security specs (`telemetry-gateway.spec.ts`, `spatial-query.spec.ts`, updated geofence & playback specs).
   - `@fleetos/api` real PostGIS integration tests (`apps/api/test/integration/postgis-spatial.integration.spec.ts` run under `test:rls` in GitHub Actions `postgis/postgis:16-3.4`).
10. **Documentation & Status Gate Update**:
   - Create/update all required markdown reports + `TESTING_AND_VERIFICATION_REPORT.md` + `PHASE_C_FINAL_REMEDIATION_REPORT.md` strictly matching executed CI/local results, commit, push, verify live CI green, and keep formal acceptance (`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`) gated on explicit Project Owner approval before starting Phase D.

---

## 2. Consolidated Phase C Final Settlement Addendum (`C-14` – `C-19`)

- Subsequent to initial `C-01`–`C-13` delivery, Phase C settlement and final C-19 remediation resolved `C-14` (viewport-decoupled WS lifecycle + auth/org handling), `C-15` (deterministic viewport membership + debounced metadata fetch), `C-16` (pure React state reconciliation outside setters), `C-17` (18-check headless Chromium/Edge MapLibre WebGL smoke & 17-route responsive presentation audit + `docs/MAPLIBRE_BROWSER_TESTING.md`), `C-18` (cross-doc reconciliation & `PHASE_C_FINAL_REMEDIATION_REPORT.md`), `C-19` (`TelemetryRetentionStore` hard `500`/`2000` pure-LRU bounds, zero global cross-vehicle timestamp interference, and `exitRevision`/`organizationEpoch` request-generation protection against pre-exit snapshot resurrection), and `C-20`–`C-21` (strict WS org validation + doc parity), verified on commit `69bc647` in CI Run `48230297702` (`48096585128`–`48122182743` earlier CI runs preserved).
