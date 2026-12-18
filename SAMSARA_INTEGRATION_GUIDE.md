# FleetOS — Samsara Integration Guide (`D-04`)

**Last Updated:** 2026-12-18  
**Issue ID:** `D-04`  
**Adapter File:** [samsara.adapter.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/gps/adapters/samsara.adapter.ts)  
**Shared HTTP Client:** [oem-http-client.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/gps/adapters/oem-http-client.ts)  
**Verification Status:** **Implemented & Unit / Mock-HTTP Verified — Live Sandbox `BLOCKED`** *(no official Samsara sandbox account or `apiToken` provisioned in this environment)*.

## 1. Official API Contract Implemented
Grounded in `developers.samsara.com` API v2 specifications:

- **Authentication:** `Authorization: Bearer <apiToken>` (`minLength: 16`, `maxLength: 512`).
- **Regional Endpoints:** Defaults to `https://api.samsara.com`; EU region `https://api.eu.samsara.com` accepted. Enforced by `assertAllowedOemBaseUrl()` (`https://` only, `*.samsara.com` domain allowlist, blocks loopback/private RFC1918/metadata SSRF hosts).
- **Vehicle Sync (`POST /api/v1/gps/integrations/:id/sync-devices`):**
  - Calls `GET /fleet/vehicles?limit=512&after=<cursor>` across up to `20` pages.
  - Registers/updates tenant-scoped `GpsDevice` records inside `runInTenantTransaction` within subscription device quota (`assertGpsDeviceQuota`).
  - Skips identifiers already bound to another integration config (never hijacks existing bindings or crosses tenants).
- **Incremental Telemetry Sync (`POST /api/v1/gps/integrations/:id/sync`):**
  - Calls `GET /fleet/vehicles/stats/feed?types=gps,engineStates,obdOdometerMeters,fuelPercents&after=<cursor>`.
  - Follows `pagination.hasNextPage` and `pagination.endCursor` even when `data` is empty (per official feed pagination contract).
  - Persists non-secret `endCursor` + `lastSyncAt` in `integration_configs.sync_cursor_json` (migration `20261218000001_phase_d_stage2_sync_cursor`).
- **Webhook Verification (`POST /api/v1/gps/webhooks/:configId`):**
  - Headers: `X-Samsara-Timestamp`, `X-Samsara-Signature` (`v1=<64-hex-HMAC-SHA256>`), optional `X-Samsara-Event-Id`.
  - Base64-decodes `webhookSecret` (`secretKey`) before computing `HMAC-SHA256(decodedKey, "v1:" + X-Samsara-Timestamp + ":" + rawBodyBytes)` with `timingSafeEqual` and +/-5m / +60s clock-skew checks + atomic `webhook_receipts` replay protection.
- **Canonical Field Normalization (`dataSource = OEM_API`, `isSimulated = false`):**
  - `gps.speedMilesPerHour * 1.609344` → `speedKmh`
  - `obdOdometerMeters.value / 1000` → `odometerKm`
  - `gps.headingDegrees` → `heading`
  - `engineStates` latest `"On"`/`"Idle"` → `true`, `"Off"` → `false` (+ `sensors.engineState`)
  - `fuelPercents` latest `value` (0..100) → `fuelLevelPct`
  - Missing fields remain `null` (never fabricated).
- **Resilience & Error Safety:**
  - `AbortSignal.timeout` (default `10s`, clamped `250ms..30s`).
  - Retries `429` honoring `Retry-After` (capped `30s`) and transient `502`/`503`/`504`/network failures with exponential backoff (`maxRetries: 3`).
  - Fails fast on `401`/`403`/`400`; redacts `Bearer`, `apiToken`, `webhookSecret`, and URIs via `sanitizeConnectionErrorMessage()`.

## 2. Configuration Schema
| Key | Type | Required | Notes |
|---|---|---|---|
| `apiToken` | `secret` | Yes | Encrypted via AES-256-GCM with AAD `${organizationId}:SAMSARA`. Never returned or logged. |
| `webhookSecret` | `secret` | No | Base64-encoded Samsara webhook `secretKey`; enables signed inbound webhooks. Required if receiving webhooks. |
| `baseUrl` | `url` | No | HTTPS `*.samsara.com` endpoint (defaults to `https://api.samsara.com`). |

## 3. Enabling & Verifying Live Sandbox (`BLOCKED` Step)
To promote `D-04` beyond `IMPLEMENTED_UNVERIFIED_LIVE` / `BLOCKED`:
1. Provision a Samsara sandbox org and a read-only API token (`Vehicles` + `Vehicle Stats` read scopes).
2. Configure the integration in `/integrations` (or `POST /api/v1/gps/integrations` with `providerCode: "SAMSARA"`).
3. Call `POST /api/v1/gps/integrations/:id/verify`, `sync-devices`, and `sync` against staging PostgreSQL/PostGIS.
4. Configure a Samsara test webhook pointing at `/api/v1/gps/webhooks/:configId` and verify `X-Samsara-Signature` acceptance + replay rejection.
5. Capture anonymized live responses confirming cursor advance, vehicle mapping, PostGIS `geom` sync, and WebSocket tenant isolation.
