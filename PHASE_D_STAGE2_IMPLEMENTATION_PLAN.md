# FleetOS — Phase D Stage 2 Architecture & Implementation Plan (`D-04`, `D-05`, `D-06`)

**Date:** 2026-12-09  
**Baseline:** Phase D Stage 1 Audited (`36a21ba7aeb8088c2586805d4bc00c5df70ee018`) & Remediated in Working Tree (see [PHASE_D_STAGE1_REMEDIATION_REPORT.md](./PHASE_D_STAGE1_REMEDIATION_REPORT.md) & [PHASE_D_STAGE1_FINAL_VERIFICATION.md](./PHASE_D_STAGE1_FINAL_VERIFICATION.md))  
**Authorization Gate:** **PLANNING ONLY — Stage 2 implementation is NOT authorized and MUST NOT start until:** (1) Pending live PostgreSQL + Redis CI verification confirms `ST1-01`–`ST1-06` integration suites (`telemetry-pipeline-e2e.integration.spec.ts` + `tenant-rls` + `postgis-spatial` + `queue-redis`) pass with zero skipped tests, (2) Official OEM/hardware specifications & test artifacts from [PHASE_D_HARDWARE_REQUIREMENTS.md](./PHASE_D_HARDWARE_REQUIREMENTS.md) are supplied, and (3) Project Owner issues explicit authorization.

---

## 1. Pre-Stage-2 Prerequisite Gate (Stage 1 Audit Remediations)

All six defects identified in [PHASE_D_STAGE1_FINAL_AUDIT.md](./PHASE_D_STAGE1_FINAL_AUDIT.md) have been implemented in code and verified by local typecheck, lint, production build, and unit/security test runs (`91 passed | 0 failed`). Live database/Redis execution remains gated on CI / provisioned container runtime before Stage 2 begins:

1. **`ST1-01` (High — `PARTIALLY FIXED`):** Replaced `try { tx.telemetryEvent.create } catch (P2002)` in [telemetry-processor.service.ts](./apps/api/src/gps/telemetry-processor.service.ts) with `createMany({ skipDuplicates: true })` (`ON CONFLICT DO NOTHING`) so concurrent duplicate packets never trigger `SQLSTATE 25P02` transaction abort. Unit-verified; live PostgreSQL verification added in [telemetry-pipeline-e2e.integration.spec.ts](./apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts) (queued for PG runtime).
2. **`ST1-02` (Medium — `FIXED`):** Restricted cross-tenant Redis queue counts in `GET /api/v1/gps/queues/status` to Platform Super Admin (`auth.isPlatformSuperAdmin`), returning tenant-scoped dead-letter summary only for authorized tenant callers across all roles (`queues-and-sweepers.spec.ts` role matrix passed; live Redis/PG check queued).
3. **`ST1-03` (Medium — `PARTIALLY FIXED`):** Added `ParseEnumPipe(DeadLetterStatus, { optional: true })` on `GET /gps/dead-letters?status=` and atomic `PENDING -> REQUEUED` conditional `updateMany` claim + fast enqueue rollback inside `GpsService.replayDeadLetter()`. Unit concurrency & rollback verified; live PostgreSQL+Redis contention test queued.
4. **`ST1-04` (Medium — `FIXED`):** Tracked and drained `pendingTerminalFailures` during `TelemetryIngestWorker.onModuleDestroy()`, scrubbed URL/AUTH/password credentials in `sanitizeConnectionErrorMessage()`, bounded Redis health/enqueue readiness checks, and rebuilt `RedisIoAdapter` startup retry/fallback/recovery tracking (`queues-and-sweepers.spec.ts` passed).
5. **`ST1-05` (Low — `PARTIALLY FIXED`):** Added optional caller transaction (`tx?`) in `AlertsService.createOrDeduplicate()` so `DEVICE_OFFLINE` alerts commit atomically with `gpsDevice` transitions in `MaintenanceSweeperWorker`. Unit rollback/retry verified; live PG rollback test queued.
6. **`ST1-06` (Low — `PARTIALLY FIXED`):** Authored genuine zero-mock PostgreSQL/PostGIS + Redis integration coverage in [telemetry-pipeline-e2e.integration.spec.ts](./apps/api/test/integration/telemetry-pipeline-e2e.integration.spec.ts) (`4` E2E tests typechecked; skipped locally awaiting PostgreSQL + Redis containers / CI push).

---

## 2. Shared Stage 2 Architectural Additions (Additive to Stage 1)

1. **Tenant-Safe Poll Scheduler & Cursor Storage (for Polling Adapters `D-04`, `D-05`):**
   - **Database Extension (future migration):** Add nullable `poll_cursor_json JSONB`, `poll_interval_seconds INTEGER`, `last_poll_error TEXT`, and `last_poll_error_at TIMESTAMPTZ` on `integration_configs`, plus a narrow `SECURITY DEFINER` function `fn_gps_list_active_polling_configs(p_after_id UUID, p_limit INT)` (reading strictly `integration_configs` + `gps_providers` where `integration_mode IN ('OEM_TELEMATICS', 'THIRD_PARTY_HARDWARE')` and `status = 'ACTIVE'`, returning ONLY `(id, organization_id, provider_code)`, **never** returning `credentials_encrypted` across the helper boundary, owned by `fleetos_auth_definer`, granted strictly to `fleetos_auth`).
   - **Worker Execution:** A BullMQ repeatable poll dispatcher acquires a short Redis per-integration lock (`poll-lock:${integrationConfigId}`) and enqueues a per-tenant job `poll-integration-feed` carrying `{ organizationId, integrationConfigId }`. The poll worker opens `runInTenantTransaction(organizationId, ...)` as `fleetos_app`, reads `integrationConfig`, decrypts credentials with AAD `${organizationId}:${providerCode}`, invokes `adapter.pollDevices(PollAdapterContext)`, updates `poll_cursor_json` monotonically, and hands resulting `RawTelemetryReading[]` into `TelemetryQueueService` (`telemetry-ingest`).
2. **Protocol Verification Gate:** Every Stage 2 adapter implements `GpsProviderAdapter` in `apps/api/src/gps/adapters/*` with `hardwareVerificationStatus = 'VERIFIED'` ONLY after vendor fixture tests pass against verified documentation. Until verified, `gps_providers` flags/seed entries stay disabled (`isActive = false`) or absent.

---

## 3. Detailed Stage 2 Design Specifications

### A. `D-04` — Samsara Commercial OEM Telematics Adapter (`OEM_TELEMATICS`)

1. **Required Official Documentation:**
   - Official Samsara API specification for vehicle GPS locations/stats feeds, pagination cursors, and rate-limit headers (`PENDING_SPECIFICATION`).
   - Official Samsara webhook v1/v2 HMAC raw-body signing algorithm specification (`PENDING_SPECIFICATION`).
   - Validated customer/sandbox API scope list and error payload reference (`PENDING_SPECIFICATION`).
2. **Authentication Requirements:**
   - Credentials stored encrypted per tenant (`EncryptionService`, AAD `${organizationId}:SAMSARA`) after `SamsaraGpsAdapter.validateCredentials()` checks required fields (`apiToken` or OAuth client credentials + optional `webhookSecret`, verified strictly against official Samsara docs before finalizing DTO schema).
   - Outbound HTTP client enforces `https://` allowlisted official Samsara API base domain only (SSRF guard, strict timeouts, no secret leakage in error messages or Axios/fetch exceptions).
3. **Supported Telemetry Fields:**
   - Canonical target mapping into `RawTelemetryReading`: `deviceIdentifier` (Samsara vehicle/gateway ID mapped during device onboarding), `latitude`, `longitude`, `speedKmh` (unit conversion from vendor unit if mph/m/s per official spec -> `km/h`), `heading`, `ignitionOn` (engine state per official spec), `odometerKm` (meters/miles conversion per spec -> `km`), `fuelLevelPct`, bounded `sensors` metadata (`<= 32` primitive keys), `recordedAt` ISO UTC, `dataSource: TelemetryDataSource.OEM_API`, `isSimulated: false`, `ingestProtocol: HTTP_POLL` or `WEBHOOK`.
4. **Data Normalization Requirements:**
   - Explicit unit conversion rules verified from official Samsara docs before coding; handle null/absent optional sensor fields without fabricating defaults; reject `(0,0)` / out-of-range coordinates via existing `validateTelemetryReading()`.
5. **Webhook or Polling Architecture:**
   - Hybrid per official spec:
     - **Webhook mode (`supportsWebhook = true`):** Route through existing `POST /api/v1/gps/webhooks/:configId` capturing raw body bytes, verifying vendor signature inside `SamsaraGpsAdapter.verifyWebhookRequest()` with timing-safe comparison and replay protection (`webhook_receipts`).
     - **Polling mode (`supportsPolling = true`):** `PollIntegrationWorker` fetches incremental cursor pages via `pollDevices(PollAdapterContext)` cleanly under per-config Redis lock and advances `poll_cursor_json` only after `telemetry-ingest` enqueue/commit succeeds.
6. **Device Identification & Organization Mapping:**
   - `IntegrationConfig` binds customer integration to one `organizationId` (tenant transaction). External Samsara device/vehicle ID maps strictly to `GpsDevice.deviceIdentifier` within `(organizationId, integrationConfigId)` (`@@unique([organizationId, deviceIdentifier])`). Unregistered devices increment `rejected` metrics cleanly without auto-creating vehicles across tenants.
7. **Retry & Error Handling:**
   - Respect vendor HTTP `429 Retry-After` and transient `5xx` network timeouts via BullMQ delayed retry/backoff; classify HTTP `401`/`403` authentication failures as `UnrecoverableError` transitioning `IntegrationConfig` error metadata + tenant alert without infinite retry loops.
8. **Security Requirements:**
   - Zero plaintext secret logging; strict raw-byte HMAC signature validation; outbound domain allowlist preventing arbitrary SSRF targets; fail-closed PostgreSQL `fleetos_app` RLS across cursor & device lookups.
9. **Integration Tests Planned:**
   - Unit normalization/unit-conversion & HMAC raw-body fixture suite (from official Samsara docs).
   - WireMock/local HTTP mock-server tests covering pagination cursors, `429 Retry-After`, `401` unrecoverable error handling, delayed/out-of-order rejection, and cross-tenant isolation in `runInTenantTransaction`.
10. **Acceptance Criteria:**
    - Official Samsara docs cited & test fixtures verified; credentials validated & AES-256-GCM encrypted; cursor polling + webhook replay protection verified; multi-tenant isolation & DLQ handling green locally & in CI without real customer keys committed.

---

### B. `D-05` — Geotab Commercial OEM Telematics Adapter (`OEM_TELEMATICS`)

1. **Required Official Documentation:**
   - Official MyGeotab JSON-RPC SDK / `Authenticate` & `GetFeed` (`LogRecord`, `StatusData`, `Device`) reference specification (`PENDING_SPECIFICATION`).
   - Official session expiry, federation server redirect (`ThisServer` / regional host routing), and diagnostic ID taxonomy for odometer/ignition/fuel (`PENDING_SPECIFICATION`).
2. **Authentication Requirements:**
   - Tenant-scoped credentials (`database`, `username`, password/API credential stored encrypted with AAD `${organizationId}:GEOTAB`).
   - Ephemeral MyGeotab session tokens cached **per `integrationConfigId` inside Redis with TTL** (strictly bounded below vendor expiry and wiped on `401`/credential rotation), never persisted unencrypted in PostgreSQL or shared across tenants.
3. **Supported Telemetry Fields:**
   - Mapping Geotab GPS coordinates (`LogRecord`) plus correlated diagnostic `StatusData` (speed, odometer, ignition, fuel level) into `RawTelemetryReading` with `dataSource: TelemetryDataSource.OEM_API`, `ingestProtocol: IngestProtocol.HTTP_POLL`, `isSimulated: false`.
4. **Data Normalization Requirements:**
   - Deterministic pairing of Geotab `device.id` / serial number -> `GpsDevice.deviceIdentifier`, unit conversion per official Geotab metric specification, out-of-order/duplicate timestamp protection via `(deviceId, recordedAt)` unique index.
5. **Webhook or Polling Architecture:**
   - Primarily cursor-based polling (`supportsPolling = true`, `supportsWebhook = false` unless Geotab push add-in / Data Connector webhook format is explicitly specified and verified).
   - Stores monotonic MyGeotab feed `toVersion` cursor cleanly per `(organizationId, integrationConfigId)` inside `poll_cursor_json` after batch enqueue succeeds.
6. **Device Identification & Organization Mapping:**
   - Maps Geotab device identifier -> `GpsDevice` (`organizationId`, `integrationConfigId`, `vehicleId`); rejects unknown or archived vehicle bindings inside `TelemetryProcessorService`.
7. **Retry & Error Handling:**
   - Handles session expiration (`InvalidUserException` / expired session ID) by clearing Redis session cache and re-authenticating once before failing; tracks consecutive auth failures cleanly without account lockout storming.
8. **Security Requirements:**
   - Validates MyGeotab federation server hostnames strictly against verified `*.geotab.com` TLS patterns (`rediss`/`https` SSRF defense); redacts JSON-RPC `credentials`/`sessionId` from all Nest logger outputs and Dead-Letter payloads! (**Critical:** DLQ job payload for Geotab/Samsara must NEVER inline decrypted OEM credentials — only `{ organizationId, integrationConfigId, readings }`!)
9. **Integration Tests Planned:**
   - Mocked JSON-RPC MyGeotab feed server tests: session cache hit/refresh, federation redirect validation & SSRF rejection (`evil.example.com`), cursor advancement on success vs rollback on enqueue error, multi-tenant cache key isolation, and DLQ privacy.
10. **Acceptance Criteria:**
    - Official MyGeotab docs verified; zero session leaks across orgs; zero plaintext passwords in DB/logs/DLQ; SSRF allowlist verified; all Stage 2 unit & integration suites pass.

---

### C. `D-06` — Teltonika / Physical Hardware Protocol Adapter (`THIRD_PARTY_HARDWARE`)

1. **Required Official Documentation:**
   - Finalized Project Owner confirmation of the actual hardware manufacturer/model and firmware protocol (`PENDING_HARDWARE_SPEC`).
   - If Teltonika is confirmed: Official Teltonika Codec 8 / Codec 8 Extended / Codec 16 TCP/UDP binary protocol manual, ACK specification, and official IO Element ID table matching confirmed device model (`PENDING_SPECIFICATION`).
   - Authorized gateway forwarding vs direct socket deployment decision from Project Owner (`TCP_GATEWAY` vs `WEBHOOK`).
2. **Authentication Requirements:**
   - **Gateway / HTTP Webhook Path:** Raw-byte HMAC or bearer gateway secret validated via `verifyWebhookRequest` per tenant `IntegrationConfig`.
   - **Direct TCP/UDP Socket Listener Path (if selected):** Because raw binary GPS packets typically carry an IMEI without cryptographic signatures, require explicit transport perimeter security (TLS / carrier private APN / IPSec tunnel / source IP allowlist) AND pre-registered device binding (`GpsDevice.imeiOrSerial`) before accepting packets. Never auto-register unauthenticated arbitrary IMEIs into any tenant!
3. **Supported Telemetry Fields:**
   - Exact decoded AVL GPS fields (latitude, longitude scaled per codec spec, speed `km/h`, angle/heading, timestamps, satellites/accuracy HDOP) + configured IO elements (`ignition`, odometer, fuel level, battery voltage -> bounded `sensors`), tagged `dataSource: TelemetryDataSource.THIRD_PARTY_HARDWARE`, `isSimulated: false`, `ingestProtocol: TCP_GATEWAY | UDP_GATEWAY | MQTT_GATEWAY | WEBHOOK`.
4. **Data Normalization Requirements:**
   - Pure, crash-safe `Buffer` parser with strict packet length, CRC-16 check, record count bounds (`<= 500`), coordinate bounds checking, and defensive rejection of truncated or malformed frames (never allocating unbounded buffers on arbitrary network length headers).
5. **Webhook or Polling Architecture:**
   - Event-driven binary gateway process (separate Nest microservice/entrypoint or isolated gateway worker) decoding raw packet -> sending vendor ACK ONLY after `TelemetryQueueService.enqueueTelemetryBatch()` persists job reliably to BullMQ -> releasing ACK back to device so device safely clears NVRAM flash! (If Redis queue fails, omit ACK / close socket so hardware retains unacknowledged coordinates cleanly!)
6. **Device Identification & Organization Mapping:**
   - **CRITICAL MULTI-TENANT SECURITY BOUNDARY:** IMEI (`15`-digit hardware ID) alone MUST resolve cleanly through a new narrowly scoped `SECURITY DEFINER` function `fn_gps_resolve_registered_device_by_imei(p_imei TEXT)` owned by `fleetos_auth_definer` and granted ONLY to a dedicated hardware ingress / `fleetos_auth` role, returning strictly `(device_id, organization_id, integration_config_id)` when `integration_configs.status = 'ACTIVE'`, `gps_providers.is_active = TRUE`, and device pairing is unambiguous! Add database uniqueness constraint / validation ensuring one active physical IMEI cannot silently belong to multiple active integrations across organizations.
7. **Retry & Error Handling:**
   - Malformed CRC / unknown protocol packets: log redacted IP/IMEI rejection count, increment per-IP rate limiter, drop without enqueueing (`no ACK`). Valid packet + transient queue error: disconnect cleanly without `ACK` so hardware retransmits buffered history cleanly. Valid packet + post-enqueue processing error: retried in BullMQ and captured cleanly in tenant-scoped `telemetry_dead_letters`.
8. **Security Requirements:**
   - Socket idle timeout, max frame size limit (`<= 64 KB`), per-IP connection rate limit, no unauthenticated `IMEI` auto-provisioning, mandatory CRC verification, and clean isolation from `fleetos_app` unauthenticated queries.
9. **Integration Tests Planned:**
   - Binary Codec fixture parser unit tests (valid single/multi-record packet, invalid CRC rejection, truncated buffer safety, coordinate sign/scaling accuracy, out-of-order FIFO history).
   - Gateway integration test verifying: unknown IMEI rejected cleanly without DB write, cross-tenant IMEI isolation, ACK sent strictly AFTER BullMQ enqueue, omitted ACK on queue failure, and live Redis worker -> PostgreSQL `telemetry_events` & `vehicle_locations` update.
10. **Acceptance Criteria:**
    - Physical hardware model & official protocol spec confirmed by Project Owner; parser passes real captured hex packet fixtures; global IMEI resolution enforces strict single-tenant binding and PostgreSQL `FORCE RLS`; end-to-end gateway -> BullMQ -> PostGIS pipeline verified without hardware guesswork.
