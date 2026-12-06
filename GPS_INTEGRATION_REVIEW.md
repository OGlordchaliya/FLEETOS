# FleetOS — GPS Integration Review

**Review Date:** 2026-12-06

## 1. Implemented Capabilities (`apps/api/src/gps`, `apps/api/src/geofences`, `apps/api/src/main.ts`)

- **Provider Adapter Architecture:**
  - `SIMULATOR`: dev/testing-only (`isSimulated: true`), blocked in production unless `ENABLE_GPS_SIMULATOR=true`, rejected on public inbound webhooks (`403 Forbidden`) both in TypeScript and inside SQL (`fn_gps_resolve_active_webhook_config` filters `p.integration_mode <> 'SIMULATOR'`).
  - `GENERIC_WEBHOOK`: canonical timestamp-bound HMAC-SHA256 adapter (`x-fleetos-timestamp`, `x-fleetos-signature: sha256=<hex>` over `${rawTimestamp}.${rawBody}`, optional `x-fleetos-nonce`).
  - `THIRD_PARTY_WEBHOOK`: secondary protocol adapter (`x-webhook-timestamp`, `x-webhook-signature: v1=<hex>` over `v1:${rawTimestamp}:${rawBody}`, optional `x-webhook-id`, supports `events`/`records`/array/object envelopes).
- **Webhook Transport, Cryptographic & Transactional Hardening:**
  - `main.ts` enables `{ rawBody: true }` and enforces a dedicated `256kb` Express JSON parser with raw `Buffer` preservation on `/api/v1/gps/webhooks`.
  - Timing-safe HMAC verification compares decoded 32-byte SHA-256 digests directly over incoming raw request bytes (`req.rawBody`), rejecting altered payloads, whitespace differences, and key-reordered JSON when re-sent under an existing signature.
  - Enforces a `±300s` timestamp replay window (`+60s` clock skew), validates and normalizes incoming payloads BEFORE opening a DB transaction, and runs `webhook_receipts` creation together with `TelemetryProcessorService.processReadingsInTransaction` inside **one atomic `runInTenantTransaction`** so failed ingestion rolls back `webhook_receipts` cleanly instead of blocking retries, while valid committed deliveries reject duplicates (`P2002`).
  - Emits WebSocket broadcasts, geofence evaluation, speed alerts, and `GPS_WEBHOOK_INGESTED` audit events strictly **post-commit** (`emitPostCommitEffects`).
  - Rejects telemetry targeted at archived vehicles (`vehicle.archivedAt !== null` or `vehicle.status === ARCHIVED`) or non-matching tenant vehicles (`vehicle.organizationId !== organizationId`).
  - Strict payload type validation rejects non-finite/boolean numbers, malformed JSON, empty batches, and `>500`-item batches; audit events never log secrets or signature strings.
  - Verified by `apps/api/test/gps/webhook-security.spec.ts` (`5` HTTP/unit specs including transactional rollback retry test) and live PostgreSQL rollback/replay/archived-vehicle test #7 in `apps/api/test/integration/tenant-rls.integration.spec.ts`.
- **Telemetry Validation, Deduplication & WebSockets:** `validateTelemetryReading` rejects `(0,0)`, invalid coordinates, `>300 km/h`, and future skew; `TelemetryProcessorService` deduplicates `(deviceId, recordedAt)` and prevents out-of-order `VehicleLocation` overwrites; `TelemetryGateway` verifies JWT session & tenant membership.

## 2. Remaining Gaps & External Blockers

1. **Synchronous Ingestion (Phase D):** `TelemetryProcessorService` currently runs inline inside the webhook tenant transaction rather than queuing high-volume payloads via BullMQ + Redis workers.
2. **Offline Detection Sweeper (Phase D):** No repeatable BullMQ cron job yet scans stale/offline transitions to trigger `DEVICE_OFFLINE` alerts.
3. **Commercial OEM Hardware Adapters (`BLOCKED BY EXTERNAL DEPENDENCY`):** Proprietary OEM adapters (Samsara, Geotab, Teltonika, Wialon) require vendor specifications and authorized credentials.
4. **MapLibre GL JS & PostGIS Spatial Queries (Phase C):** Map UI (`FleetMapPanel.tsx`) still renders an SVG grid instead of MapLibre tiles + PostGIS geometry queries.
