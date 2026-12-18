# FleetOS — MyGeotab Integration Guide (`D-05`)

**Last Updated:** 2026-12-18  
**Issue ID:** `D-05`  
**Adapter File:** [geotab.adapter.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/gps/adapters/geotab.adapter.ts)  
**Shared HTTP Client:** [oem-http-client.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/gps/adapters/oem-http-client.ts)  
**Verification Status:** **Implemented & Unit / Mock-HTTP Verified — Live Test Database `BLOCKED`** *(no official MyGeotab sandbox database or credentials provisioned in this environment)*.

## 1. Official MyGeotab JSON-RPC Contract Implemented
Grounded in `geotab.github.io` MyGeotab API v1 JSON-RPC specifications (completely decoupled from Samsara):

- **Endpoint:** `POST https://<server>/apiv1` (defaults to `https://my.geotab.com`).
- **Authentication & Cluster Redirect:**
  - Invokes `{ method: "Authenticate", params: { database, userName, password } }` when no `sessionId` is stored.
  - Follows cluster redirect `result.path` (e.g., `my23.geotab.com`) strictly after `assertAllowedOemBaseUrl(..., { allowedHostSuffixes: ['geotab.com'] })` validation (blocking SSRF redirects such as `169.254.169.254`).
- **Session Renewal:**
  - Reuses encrypted `sessionId` across calls (up to 14-day MyGeotab lifetime).
  - Detects JSON-RPC HTTP `200` `error` envelopes (`InvalidUserException` / `SessionExpired` / `AuthenticationException`), transparently re-authenticates **once** when `password` is configured, and returns `updatedCredentials` so `GpsService` re-encrypts the refreshed `sessionId` inside `credentials_encrypted` (AAD `${organizationId}:GEOTAB`).
  - `sessionId` and `password` are **never** stored in `sync_cursor_json`, audit logs, or API responses.
- **Device Sync (`POST /api/v1/gps/integrations/:id/sync-devices`):**
  - Invokes `Get` (`typeName: "Device"`, `resultsLimit: 1000`).
  - Maps `id` → `deviceIdentifier`, `serialNumber` → `imeiOrSerial`, `deviceType` → `hardwareModel`, enforcing `assertGpsDeviceQuota` and tenant isolation.
- **Incremental Feed Sync (`POST /api/v1/gps/integrations/:id/sync`):**
  - Calls `GetFeed` for `LogRecord` (`fromVersion`, `resultsLimit: 500`, max `10` pages) and stores returned `toVersion` in `sync_cursor_json.logRecordFromVersion`.
  - Calls `GetFeed` for `StatusData` and enriches matching `LogRecord` rows (within `60s` per device) for `DiagnosticOdometerId` (meters → `odometerKm`), `DiagnosticIgnitionId` (`>= 0.5` → `ignitionOn`), and `DiagnosticFuelLevelId` (`0..100` → `fuelLevelPct`).
  - Preserves `speed` directly as km/h and `heading: null` (MyGeotab `LogRecord` omits heading; never fabricated).
  - Tags `dataSource = OEM_API`, `ingestProtocol = HTTP_POLL`, `isSimulated = false`.
- **Health Check (`POST /api/v1/gps/integrations/:id/verify`):**
  - Invokes `Get` (`typeName: "Device"`, `resultsLimit: 1`) and returns real `VERIFIED` or `FAILED` with redacted error details.

## 2. Configuration Schema
| Key | Type | Required | Notes |
|---|---|---|---|
| `database` | `text` | Yes | MyGeotab database identifier. |
| `userName` | `text` | Yes | Least-privilege read-only MyGeotab API user email. |
| `password` | `secret` | Conditional | Required unless an active `sessionId` is supplied; enables automatic renewal. |
| `sessionId` | `secret` | Conditional | Optional pre-issued session token (re-encrypted on renewal). |
| `server` | `url` | No | HTTPS `*.geotab.com` host (defaults to `https://my.geotab.com`). |

## 3. Enabling & Verifying Live Test Database (`BLOCKED` Step)
1. Provision a MyGeotab demo/sandbox database with a dedicated read-only API user.
2. Create the integration via `POST /api/v1/gps/integrations` (`providerCode: "GEOTAB"`).
3. Verify `POST /api/v1/gps/integrations/:id/verify`, `sync-devices`, and `sync` against staging PostgreSQL/PostGIS.
4. Confirm incremental `toVersion` cursor advancement, `InvalidUserException` session renewal, and tenant isolation across two staging orgs.
