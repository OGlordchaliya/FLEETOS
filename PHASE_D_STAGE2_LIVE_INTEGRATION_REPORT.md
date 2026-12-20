# FleetOS — Phase D Stage 2 Live Integration Report

**Date:** 2026-12-20  
**Policy:** Mock-HTTP / loopback tests are strictly separated from live vendor sandbox and live container executions.

## 1. Live Infrastructure Tests Executed (GitHub Actions CI Run `#46` / `50646048166`)
- **PostgreSQL 16 + PostGIS 3.4 (restricted dual roles `fleetos_app`, `fleetos_auth`, `fleetos_auth_definer`):** Verified all migrations (`20261205000001` through `20261220000001`), `rls_tables=29`, `force_rls=29`, `roles=10`, `fn_gps_resolve_tcp_device_by_imei` `42501` deny on `fleetos_app`, webhook receipt commit/rollback, offline sweeper, DLQ replay, and `M-01` backup/restore drill.
- **Redis 7 + BullMQ:** Verified async telemetry queue ingest, retry exhaustion → DLQ, graceful shutdown drain, Socket.IO Redis adapter fallback, worker readiness health transitions, and 2-instance distributed throttling (`total=27 passed=27 failed=0 skipped=0 todo=0`).
- **MinIO (S3-compatible):** Verified upload, presigned retrieval, delete, cross-tenant denial, and orphan rollback (`object-storage-minio.integration.spec.ts` `2/2`).

## 2. External Vendor Live Integrations (`BLOCKED`)

| Integration | Code Status | Mock/Unit Verified | Live Sandbox Executed? | Status | Required External Access |
|---|---|---|---|---|---|
| **`D-04` Samsara API v2** | Implemented (`samsara.adapter.ts`) | Yes (`5/5` + `oem-sync-security` `2/2` + `integration-onboarding` `5/5`) | **No** | **`BLOCKED`** | Sandbox org, read-only `apiToken` (`Vehicles` + `Vehicle Stats`), optional base64 webhook `secretKey`, HTTPS webhook target. |
| **`D-05` MyGeotab JSON-RPC** | Implemented (`geotab.adapter.ts`) | Yes (`4/4` + `oem-sync-security` `2/2` + `integration-onboarding`) | **No** | **`BLOCKED`** | Sandbox MyGeotab database name, read-only service user email, password/sessionId. |
| **`D-06` Physical GPS Tracker** | Teltonika Codec 8/8E + `TcpTelemetryService` wired off-by-default | Yes (`7/7` + `protocol-ingestion` `5/5`, real loopback TCP) | **No** | **`BLOCKED`** | Physical device label photo, manufacturer, exact model, firmware, protocol spec, 5+ raw captures, staging bench connection. |

## 3. Missing Test Coverage Outside Local Scope
- Live Samsara `/fleet/vehicles/stats/feed` cursor pagination and live `X-Samsara-Signature` webhook delivery from Samsara cloud.
- Live MyGeotab `Authenticate` redirect behavior and real `InvalidUserException` session expiry/renewal over 14-day window.
- Live cellular TCP tracker reconnect bursts, NAT keepalives, and vendor-specific Teltonika custom IO elements (`> 255` extended IDs) or non-Teltonika protocol framing (`GT06` / UDP / MQTT).
