# FleetOS — GPS Integration Review

**Review Date:** 2026-12-05

## 1. Current Capabilities (`apps/api/src/gps`, `apps/api/src/geofences`)

- **Provider Adapter Registry:** `GpsAdapterRegistry` cleanly isolates `SIMULATOR` (`isSimulated: true`) and `GENERIC_WEBHOOK` (`dataSource: WEBHOOK`).
- **Telemetry Validation & Reliability:** `validateTelemetryReading` rejects `(0,0)` null-island, out-of-bounds WGS84 coords, negative/`>300 km/h` speed, and `>5m` future skew. `TelemetryProcessorService` deduplicates by `(deviceId, recordedAt)` and prevents out-of-order `VehicleLocation` overwrites.
- **Connection Monitoring:** `computeDeviceConnectionStatus` classifies `ONLINE` (`<= 5m`), `STALE` (`5m..30m`), `OFFLINE` (`> 30m`), and `UNCONFIGURED`.
- **WebSockets:** `TelemetryGateway` (`/telemetry`) authenticates JWT + active session + active org membership before joining `org:<organizationId>`.

## 2. Critical Gaps

1. **Webhook Signature Verification Bug (`gps.controller.ts:143`):** Passes `JSON.stringify(body)` rather than raw HTTP bytes (`rawBody`), and does not validate webhook timestamp/replay headers (`X-FleetOS-Timestamp` / `X-FleetOS-Nonce`).
2. **Synchronous HTTP Ingestion:** `TelemetryProcessorService` currently runs synchronously inside the HTTP request rather than queuing into BullMQ + Redis workers.
3. **Scheduled Offline-Device Detection:** No BullMQ cron/repeatable job currently scans for devices transitioning to `OFFLINE` to raise `DEVICE_OFFLINE` alerts automatically.
4. **Real Hardware / OEM Connectors:** No real vendor hardware or OEM APIs are connected (requires official documentation, credentials, and live device tests).
5. **Map Visualization (`FleetMapPanel.tsx`):** Currently renders an `<svg>` grid instead of MapLibre GL JS with OSM tiles, clustering, and route polylines.
