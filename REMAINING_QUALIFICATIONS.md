# FleetOS — Remaining Qualifications & External Test Procedures (`P0`–`P3`)

**Date:** 2026-12-29  
**Repository:** `OGlordchaliya/FLEETOS` (`main`)  
**Current Code Baseline Verified Locally (`task-8742`, `task-8747`, & `task-8754`, see also [PHASE_D_EXTERNAL_QUALIFICATION_CHECKLIST.md](./PHASE_D_EXTERNAL_QUALIFICATION_CHECKLIST.md)):**  
- Prisma Schema Validate PASS, TypeScript `5/5`, ESLint `0` warnings/errors, Production Builds `4/4` (`25/25` Next routes)  
- Vitest Monorepo Total: **`47` files passed | `10` skipped (`57`) — `226` tests passed | `27` skipped (`253`), `0` failed** (`@fleetos/api` `181/208`, `@fleetos/web` `39/39`, `@fleetos/mobile` `3/3`, `@fleetos/map-core` `3/3`)  
- Live `npm audit` via `ci-dependency-audit.mjs` (`task-8754`): `BLOCKED` exit `1` strictly on `@fleetos/mobile` transitive advisories (`tar@7.5.24`, `image-size@1.2.1`; `node-forge` safely updated `1.4.4 -> 1.6.0`); API & Web production dependencies remain **`0` critical / `0` high**.  
**Master Register Totals (`146` unique IDs, `0` duplicates):** `VERIFIED: 109` | `IMPLEMENTED: 17` | `OPEN: 12` | `BLOCKED: 6` | `ACCEPTED_RISK: 1` | `DEFERRED: 1` | `ACCEPTED: 0`

---

## 1. External Qualification Matrix (Credentials / Hardware / Infrastructure Required)

> FleetOS never claims external vendor, hardware, security, or production qualifications without executed verification against real external endpoints, hardware devices, or staging infrastructure. Do **not** commit credentials into `.env` or Git; supply secrets strictly through staging environment secret managers when executing a procedure below.

| Qualification | Linked Issue(s) | Current Status | Blocking Prerequisite | Exact Validation Procedure Once Unblocked |
|---|---|---|---|---|
| **Samsara Cloud API & Webhooks** | `D-04` | `BLOCKED` | Official Samsara sandbox org, read-only API token, and webhook base64 signing secret | 1. Configure `SAMSARA` in `/integrations` (encrypted via AES-256-GCM org+provider AAD). 2. Run `Check Status` (`POST /gps/integrations/:id/verify`), verify `VERIFIED`. 3. Run `Sync Devices` & `Sync Telemetry` (`POST /sync-devices`, `POST /sync`). 4. Replay signed webhook to `/api/v1/gps/webhooks/:configId` and verify `telemetry_events` row, `isSimulated=false`, cursor advance, and WebSocket delivery to `org:<id>`. |
| **MyGeotab JSON-RPC Feed** | `D-05` | `BLOCKED` | MyGeotab test database name, dedicated read-only API user, password, and server cluster | 1. Configure `GEOTAB` in `/integrations`. 2. Click `Check Status` (tests `Authenticate` cluster redirect + `Get Device`). 3. Run `Sync Devices` & `Sync Telemetry` across multiple pages (`LogRecord` + `StatusData` odometer/ignition/fuel enrichment). 4. Verify `sessionId` rotation re-encrypts transparently and secret keys never appear in `syncCursorJson` or `audit_logs`. |
| **Teltonika Physical Tracker & TLS/mTLS Proxy** | `D-06` | `BLOCKED` | Physical enclosure label, exact model/firmware, protocol spec, 5+ raw hex packet captures, L4 TLS/mTLS proxy or private APN/VPN | Execute all **10 steps** in Section 2 below and [HARDWARE_ONBOARDING_SPEC.md](./HARDWARE_ONBOARDING_SPEC.md#3-repeatable-hardware-bench-testing-procedure-execute-once-hardware-is-finalized); confirm `TCP_INGEST_TLS_TERMINATED_EXPLICITLY=true` behind external TLS/mTLS termination before setting `TCP_INGEST_ENABLED=true`. |
| **GT06 / UDP / MQTT Hardware Protocols** | `D-06` | `BLOCKED` | Confirmed vendor manual, packet framing/CRC spec, ACK bytes, and raw captures | Keep explicitly rejected (`BlockedProtocolAdapter`) until dedicated decoder + protocol adapter + security/bounds/fuzz suite pass CI. |
| **Live ClamAV Malware Scanner** | `F-05` | `BLOCKED` | Running `clamd` TCP daemon (`AV_SCANNER=clamav`, `CLAMAV_HOST`, `CLAMAV_PORT`) | Verify `/api/v1/health/ready` reports `antivirus.status=connected`; upload an inert EICAR test buffer asserting `QUARANTINED` + `403` download block, then upload clean PDF asserting `CLEAN` + presigned `200`. |
| **Cloud KMS Envelope Encryption & Rotation** | `A-04`, `AUDIT-NEW-23` | `BLOCKED` | Cloud IAM role, KMS key ARN/URI (`aws_kms` / `gcp_kms` / `azure_keyvault`) | Implement provider SDK binding for `KeyManagementProvider`, deploy to staging, test `v2` encryption + `rotateEncryptedSecret()` without disrupting active `IntegrationConfig` decryption. |
| **Live Transactional SMTP Relay** | `K-01`, `A-02` | `BLOCKED` | TLS/AUTH SMTP relay (`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE=true`) + DKIM/SPF | Verify `MailerService` fails closed on insecure prod SMTP, then deliver real verification, password-reset, invitation (`AUDIT-NEW-04`), and alert emails end-to-end without token leakage in logs. |
| **AI Assistant Live LLM Calls** | `H-01` | `BLOCKED` | `AI_PROVIDER=gemini\|openai` + `AI_API_KEY` | Run live tool-calling suite across all 5 read-only allowlisted tools + prompt-injection red-team prompts; verify `AiQuotaService` HTTP `429` tracking and secret redaction. |
| **Mobile Dependency Upgrade & Native Build** | `AUDIT-NEW-31`, `J-01`–`J-05` | `OPEN` | Android SDK/JDK/Gradle + iOS Xcode/CocoaPods / EAS CI environment, OR Owner risk acceptance in `security/owner-security-exceptions.json` | Either execute verified Expo SDK 55+/58+ + RN 0.89+ native upgrade (`tar`/`image-size` eliminated) w/ native Android/iOS smoke, OR record signed Owner exception (`approvedByOwner: true`, ref, future `expiresAt`); complete `OfflineActionQueue` AsyncStorage persistence (`AUDIT-NEW-10`). |
| **Staging Deployment, External Pentest & Scale Tests** | `M-05`, `M-06`, `L-01`–`L-05` | `OPEN` | Cloud staging infra (Managed PostGIS + Redis + S3 + HTTPS/WAF) + third-party OWASP pentest engagement | Execute `M-06` staging deploy + backup restore & rollback drill, Playwright multi-tenant E2E (`L-01`), `infra/load/telemetry-benchmark.mjs` (`L-02`), 5k-vehicle `EXPLAIN ANALYZE` (`L-03`), WebSocket storm (`L-04`), `axe-core` audit (`L-05`), and external OWASP API Top-10 pentest (`M-05`). |

---

## 2. Physical Teltonika / GPS Hardware Bench Verification Checklist (`D-06` — 10 Steps)

Do **not** ask for hardware passwords in chat. Collect [PHYSICAL_GPS_DEVICE_ONBOARDING.md](./PHYSICAL_GPS_DEVICE_ONBOARDING.md) metadata (model, firmware, protocol manual, 5+ captures) and execute the full 10-step bench protocol documented in [HARDWARE_ONBOARDING_SPEC.md](./HARDWARE_ONBOARDING_SPEC.md):
1. Isolated staging tenants (`Org A` + negative `Org B`).
2. Integration registration + IMEI device registration + vehicle pairing (`vehicleId !== null`).
3. Live GNSS packet -> `telemetry_events`, `vehicle_locations`, PostGIS `SRID 4326` trigger, `isSimulated=false`, WebSocket `org:<Org A>`.
4. Malformed / truncated / bad-CRC / out-of-range coord / negative speed rejection -> `ACK=0` (zero DB corruption & zero dedup cache pollution).
5. Identical frame retry -> idempotent deduplication (`ON CONFLICT DO NOTHING` + post-durability `BoundedPacketDeduplicator`).
6. Unknown IMEI / disabled / unpaired device -> closed handshake (`0x00`) or `ACK=0` without data loss on retry after pairing.
7. Stale (`>24h`) and future (`>5m`) timestamp skew rejection -> `ACK=0`.
8. 15-minute power disconnect -> `MaintenanceSweeperWorker` transitions `ONLINE -> STALE -> OFFLINE` + deduplicated `DEVICE_OFFLINE` alert, then chronological buffered catch-up without out-of-order overwrite.
9. Cross-tenant device delivery (`Org A` device into `Org B` config) -> rejected cleanly with zero leak into `Org B`.
10. Sustained 1,000-packet replay + transient DB/Redis outage recovery + DLQ verification.
