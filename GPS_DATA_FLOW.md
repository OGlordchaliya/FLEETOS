# FleetOS — End-to-End GPS Telemetry & Spatial Data Flow (`C-06`, `C-07`, `C-10`)

**Date:** 2026-12-07

## 1. Ingestion -> PostGIS Persistence -> Query Pipeline
1. **Authenticated Ingestion (`GpsController` -> `GpsService`):**
   - Inbound webhooks preserve raw HTTP bytes (`256kb` parser in `main.ts`), resolve integration config via restricted `fleetos_auth` (`fn_gps_resolve_active_webhook_config`, rejecting `SIMULATOR` in SQL), verify exact-byte HMAC + `±300s`/`+60s` replay window, normalize JSON before opening DB transactions, and atomically create `webhook_receipts` + invoke `TelemetryProcessorService.processReadingsInTransaction` inside `runInTenantTransaction`.
   - Simulator ticks (`POST /gps/simulator/tick`) are blocked in production unless `ENABLE_GPS_SIMULATOR=true` and stamp every record `isSimulated: true` / `TelemetryDataSource.SIMULATOR`.
2. **Coordinate Validation & Deduplication (`telemetry-validator.ts`, `TelemetryProcessorService`):**
   - Enforces finite WGS 84 coordinates (`lat` `[-90, 90]`, `lng` `[-180, 180]`), rejects `(0,0)` null-island coordinates, negative or `>300 km/h` speeds, invalid/future timestamps (`+5m` skew), archived/mismatched vehicles, and duplicate `(deviceId, recordedAt)` points.
   - Prevents out-of-order overwrites on `vehicle_locations` (`recordedAt >= currentLocation.recordedAt`), while PostgreSQL trigger `trg_*_sync_geom` keeps `geom` (`SRID 4326`) synced atomically.
3. **Tenant-Safe Spatial Queries (`SpatialQueryService`):**
   - `GET /api/v1/gps/live`: lists active vehicles enriched with `vehicleType`, active assigned driver (`vehicle_assignments` + `drivers`), active trip summary (`trips`), `ONLINE`/`STALE`/`OFFLINE`/`UNCONFIGURED` status, and `isSimulated`. Missing values stay `null` cleanly.
   - `GET /api/v1/gps/spatial/viewport`: bounds-checked (`west < east`, `south < north`, max `500`) PostGIS `&& ST_MakeEnvelope` + `ST_Intersects` query.
   - `GET /api/v1/gps/spatial/nearby`: geodesic `ST_DWithin` + `ST_Distance` query (`10m..200km`, max `200`).
   - `GET /api/v1/gps/spatial/geofences/:geofenceId/vehicles`: classifies active tenant vehicles `INSIDE` vs `OUTSIDE` using PostGIS `ST_DWithin`/`ST_Covers`.
   - `GET /api/v1/gps/vehicles/:vehicleId/playback`: chronological ascending retrieval filtered by optional ISO `from`/`to` + cursor pagination (`cursorRecordedAt`, max `1000`), calculating true spheroidal route length via `ST_Length(ST_MakeLine(geom ORDER BY recorded_at ASC)::geography)` and returning `summary.containsSimulated` cleanly.
