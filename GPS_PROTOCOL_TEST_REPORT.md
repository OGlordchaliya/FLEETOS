# FleetOS — GPS Protocol & Stage 2 Test Report

**Report Date:** 2026-12-18  
**Host:** Windows local workstation (`d:\antigravity\upgrade convoy fleet`; Docker/`psql`/Redis/MinIO absent locally)

## 1. Summary of Executed Checks (`task-6062`, `task-6070`)

| Check | Exact Command | Result | Exact Counts |
|---|---|---|---|
| Prisma Schema Validation | `prisma validate` | **PASS** (`0`) | Validated additive `syncCursorJson` on `integration_configs`. |
| Prisma Client Generation | `prisma generate` | **PASS** (`0`) | Generated Prisma Client `v6.5.0`. |
| Shared Types Build | `npm.cmd run build --workspace @fleetos/shared-types` | **PASS** (`0`) | Compiled `IMPLEMENTED_UNVERIFIED_LIVE` + sync result types. |
| Monorepo Typecheck | `npm.cmd run typecheck` | **PASS** (`0`) | `5/5` workspaces (`api`, `mobile`, `web`, `map-core`, `shared-types`). |
| ESLint | `npm.cmd run lint` | **PASS** (`0`) | `@fleetos/api` & `@fleetos/web` (`0` warnings/errors). |
| Monorepo Production Build | `npm.cmd run build` | **PASS** (`0`) | `nest build`, `next build` (`15.5.31`, `25/25` routes), `map-core`, `shared-types`. |
| Monorepo Vitest Suite | `npm.cmd test` | **PASS** (`0`) | **`44 passed \| 10 skipped (54)` files — `177 passed \| 27 skipped (204)` tests, `0` failed.** |

## 2. Breakdown by Workspace

- **`@fleetos/api`:** `35 passed | 10 skipped (45)` files — **`142 passed | 27 skipped (169)` tests** (`0` failed, `21.27s`).
- **`@fleetos/web`:** `8 passed (8)` files — **`32 passed (32)` tests** (`0` failed, incl. `IntegrationsPage.spec.tsx` `6/6`).
- **`@fleetos/map-core`:** `1 passed (1)` file — **`3 passed (3)` tests** (`0` failed).

## 3. Stage 2 & Regression GPS Suites Verified

| Test File | Passed | Skipped | Verified Scenarios |
|---|---:|---:|---|
| `test/gps/samsara-adapter.spec.ts` | `4` | `0` | Auth validation, SSRF/cleartext/host allowlist blocks, base64-decoded `X-Samsara-Signature` + replay window, multi-page vehicles & stats feed (incl. empty `data: []` with `hasNextPage=true`), mph→km/h & m→km conversions, `429 Retry-After`, `503` backoff, `401` fail-fast without token leak. |
| `test/gps/geotab-adapter.spec.ts` | `3` | `0` | Credential schema (`password` or `sessionId`), SSRF/redirect host rejection (`169.254.169.254`), `Authenticate` + cluster `path` redirect, single transparent `InvalidUserException` session renewal, incremental `LogRecord` + `StatusData` diagnostic enrichment, `Device` mapping, `401` handling. |
| `test/gps/teltonika-tcp-gateway.spec.ts` | `4` | `0` | `CRC-16/IBM` check vector (`"123456789"` → `0xBB3D`), 15-digit Luhn IMEI handshake, binary Codec 8 (`0x08`) & Codec 8E (`0x8E` + `NX` var-len IO + negative South/West coords), bad CRC / `N1!=N2` / `(0,0)` / missing IMEI rejections, real loopback TCP socket (`127.0.0.1:0`) fragmented frame ACK, duplicate suppression, corrupted CRC `ACK=0`, unknown IMEI `0x00` reject. |
| `test/gps/oem-sync-security.spec.ts` | `2` | `0` | Cross-tenant sync `404` blocks, foreign integration config device skip, quota enforcement, secret-key stripping in `syncCursorJson`, AES-256-GCM re-encryption of refreshed `sessionId`, secret-free audit metadata. |
| `test/gps/integration-onboarding.spec.ts` | `5` | `0` | `D-08` onboarding contracts, `SAMSARA` `IMPLEMENTED_UNVERIFIED_LIVE` schema & secret encryption/redaction, short token rejection, RBAC & cross-tenant guard checks. |
| `test/gps/protocol-ingestion.spec.ts` | `5` | `0` | `CANONICAL_JSON_HTTP`, bounded deduplication, device auth, default registry enables `TELTONIKA_CODEC8`, keeps `GT06` / `UDP_TRACKER_BINARY` / `MQTT_GENERIC` explicitly `BLOCKED`. |
| `test/gps/webhook-security.spec.ts` | `5` | `0` | Raw-body HMAC capture, exact byte order, `256 KB` payload limit, replay protection. |
| `test/gps/telemetry-processor-and-security.spec.ts` | `5` | `0` | `skipDuplicates`, canonical field checks, invalid fuel rejection. |
| `test/gps/telemetry-validation-adapters.spec.ts` | `6` | `0` | Simulator, generic/3rd-party webhooks, null-island, speed, skew, connection status. |
| `test/gps/telemetry-gateway.spec.ts` | `2` | `0` | Org-room WebSocket auth & cross-tenant subscribe block. |
| `test/queues/queues-and-sweepers.spec.ts` | `10` | `0` | Stage 1 BullMQ workers, DLQ replay lock, offline sweeper, shutdown drain, redaction. |
| `test/security/backend-remediation.spec.ts` | `13` | `0` | Atomic tokens, SMTP, reports, entitlements, AI, geofence tx, per-point telemetry isolation, `getLiveTracking` cap, repeatable sweepers. |

## 4. Skipped & Unverified Categories (Do NOT Count as Passed)
- **Skipped locally (`27` tests across `10` files):** `distributed-throttle-redis` (`3`), `object-storage-minio` (`2`), `phase-e-fleet-ops` (`1`), `phase-fghi-rls` (`1`), `phase-g-auth` (`1`), `phase-i-reports` (`1`), `postgis-spatial` (`3`), `queue-redis` (`3`), `telemetry-pipeline-e2e` (`4`), `tenant-rls` (`8`). Executed in GitHub Actions CI (`postgis/postgis:16-3.4` + `redis:7-alpine` + MinIO).
- **Not executed (External blockers):** Live Samsara sandbox API/webhook (`D-04`), live MyGeotab sandbox DB (`D-05`), live physical GPS tracker hardware bench session (`D-06`), live MQTT broker (`MQTT_GENERIC`), live UDP tracker (`UDP_TRACKER_BINARY`), and GT06 variant capture (`GT06`).
