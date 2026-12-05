# FleetOS — GPS Integration Review

**Review Date:** 2026-12-05

## 1. Implemented Capabilities (`apps/api/src/gps`, `apps/api/src/geofences`, `apps/api/src/main.ts`)

- **Provider Adapter Architecture:**
  - `SIMULATOR`: dev/testing-only (`isSimulated: true`), blocked in production unless `ENABLE_GPS_SIMULATOR=true`, rejected on public inbound webhooks (`403 Forbidden`).
  - `GENERIC_WEBHOOK`: canonical timestamp-bound HMAC-SHA256 adapter (`x-fleetos-timestamp`, `x-fleetos-signature: sha256=<hex>` over `${rawTimestamp}.${rawBody}`, optional `x-fleetos-nonce`).
  - `THIRD_PARTY_WEBHOOK`: secondary protocol adapter (`x-webhook-timestamp`, `x-webhook-signature: v1=<hex>` over `v1:${rawTimestamp}:${rawBody}`, optional `x-webhook-id`, supports `events`/`records`/array/object envelopes).
- **Webhook Transport & Cryptographic Hardening (Phase B Complete at Code/HTTP Level):**
  - `main.ts` enables `{ rawBody: true }` and enforces a dedicated `256kb` Express JSON parser with raw `Buffer` preservation on `/api/v1/gps/webhooks`.
  - Timing-safe HMAC verification compares decoded 32-byte SHA-256 digests directly over incoming raw request bytes (`req.rawBody`), rejecting altered payloads, whitespace differences, and key-reordered JSON when re-sent under an existing signature.
  - Enforces a `±300s` timestamp replay window (`+60s` clock skew) and persists tenant-scoped `webhook_receipts` (`P2002` rejects replayed deliveries inside the replay window).
  - Strict payload type validation rejects non-finite/boolean numbers, malformed JSON, empty batches, and `>500`-item batches; audit events never log secrets or signature strings.
  - Verified by `apps/api/test/gps/webhook-security.spec.ts` (real Nest/Express HTTP test + service unit tests).
- **Telemetry Validation, Deduplication & WebSockets:** `validateTelemetryReading` rejects `(0,0)`, invalid coordinates, `>300 km/h`, and future skew; `TelemetryProcessorService` deduplicates `(deviceId, recordedAt)` and prevents out-of-order `VehicleLocation` overwrites; `TelemetryGateway` verifies JWT session & tenant membership.

## 2. Remaining Gaps & External Blockers

1. **PostgreSQL `webhook_receipts` Write Verification:** Schema & `FORCE RLS` migration verified in CI `47531384409`; `webhook_receipts` cross-tenant RLS tested in expanded `tenant-rls.integration.spec.ts`; HTTP `P2002` replay protection unit/HTTP-tested in `webhook-security.spec.ts`.
2. **Synchronous Ingestion (Phase D):** `TelemetryProcessorService` currently runs inline in HTTP webhook requests instead of queuing via BullMQ + Redis workers.
3. **Offline Detection Sweeper (Phase D):** No repeatable BullMQ cron job yet scans stale/offline transitions to trigger `DEVICE_OFFLINE` alerts.
4. **Commercial OEM Hardware Adapters (`BLOCKED BY EXTERNAL DEPENDENCY`):** Proprietary OEM adapters (Samsara, Geotab, Teltonika, Wialon) require vendor specifications and authorized credentials.
5. **MapLibre GL JS & PostGIS Spatial Queries (Phase C):** Map UI (`FleetMapPanel.tsx`) still renders an SVG grid instead of MapLibre tiles + PostGIS geometry queries.
