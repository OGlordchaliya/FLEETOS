# FleetOS — Phase D Security Verification Report

**Report Date:** 2026-12-29  
**Classification Standard:** Explicitly separates **1) Code-Level Controls**, **2) Configuration Readiness**, **3) Deployed Verification**, and **4) Physical Hardware Compatibility**. Zero deployment or external hardware claims are inferred from code alone.

---

## 1. TLS / mTLS & GPS Deployment Security Boundary Analysis

| Verification Layer | Current State | Objective Evidence in Repository | What Remains Unverified Outside Repo |
|---|---|---|---|
| **1. Code-Level TLS/mTLS Support** | **IMPLEMENTED & UNIT-TESTED** | `TcpTelemetryGateway` (`apps/api/src/gps/adapters/tcp-telemetry-gateway.ts`) and `TcpTelemetryService` (`apps/api/src/gps/tcp-telemetry.service.ts`) enforce `node:tls` (`TLSv1.2+`), strict explicit `requestCert === true` (`TCP_INGEST_MTLS_REQUIRED=true` — **never inferred from CA file presence alone**), `rejectUnauthorized: true` only when `requestCert=true`, leaf & CA X.509 expiry/validity checks, `x509.checkPrivateKey()` match check, Option A policy immutability on `reloadTlsCertificates()` (rejecting `TLS-only <-> mTLS` transitions cleanly via hot-reload and requiring `restartListener()` / `restartFromEnv()`), active-context preservation on failed reload/restart, sanitized `tlsClientError` (`authorizationError` + message) tracking, disk-backed `reloadTlsCertificates()`, and `/health/ready` `tcpIngest` (`configured`/`active`/`verified`/`policySynchronized`). Verified across all 16 scenarios + corrected server-side untrusted-client mTLS tests (`ca: caCert` + `cert: untrustedCliCert` proving `UNABLE_TO_VERIFY_LEAF_SIGNATURE` / `SELF_SIGNED_CERT_IN_CHAIN` + `peer did not return a certificate` with zero IMEI dispatch) & live CA rotation (`ca1 -> ca1+ca2 -> ca2` for new mTLS connections only) in `teltonika-tcp-gateway.spec.ts` (`10/10`) and `health.service.spec.ts` (`8/8`). `oem-http-client.ts` enforces HTTPS + DNS-pinned `node:https`. | Live handshake against real cellular GPS tracker TLS stack & live OEM production TLS endpoints (`D-04`, `D-05`, `D-06`). |
| **2. Configuration-Level Readiness** | **CONFIGURED & ENV-GATED** | `TcpTelemetryService` (`apps/api/src/gps/tcp-telemetry.service.ts`) keeps `TCP_INGEST_ENABLED=false` by default, loads `TCP_INGEST_TLS_{CERT,KEY,CA}_PATH` & `TCP_INGEST_MTLS_REQUIRED`, fails fast in `NODE_ENV=production` on non-loopback hosts unless native TLS OR `TCP_INGEST_TLS_TERMINATED_EXPLICITLY=true` is set, and `.env.example` stays placeholder-only. `security.config.ts` & `.env.example` document `sslmode=verify-full`, `rediss://`, `SMTP_SECURE`, and `THROTTLE_AUTH_FAIL_POLICY=closed`. | Secret manager wiring (AWS/GCP/Vault) & managed certificate provisioning (`M-06`). |
| **3. Deployed TLS/mTLS Verification** | **NOT EXECUTED (`OPEN` under `M-06`)** | Code-level X.509 loopback mTLS & post-rotation handshakes passed (`teltonika-tcp-gateway.spec.ts` `10/10`) and API/Web non-root Docker images passed HTTP smoke (`Run #65`). | Real cloud staging reverse-proxy TLS (L7 HTTP/WS + L4 TCP/mTLS Envoy/HAProxy/NLB), HSTS/CSP header scan, private APN firewall ACLs, and external OWASP penetration test (`M-05`, `M-06`). |
| **4. Physical-Device TLS & Protocol Compatibility** | **NOT VERIFIED (`BLOCKED` under `D-06`)** | Codec 8 (`0x08`) / 8E (`0x8E`) parser, CRC-16/IBM, and Luhn IMEI handshake implemented from official Teltonika docs. | Tracker model confirmation, whether physical hardware supports TLS 1.2+/mTLS directly vs requiring private cellular APN/VPN tunnel, and 10-step live bench test (`PHASE_D_EXTERNAL_QUALIFICATION_CHECKLIST.md`). |

---

## 2. Phase D Core Security Controls Verification

1. **Pre-Tenant Device Lookup & PostgreSQL RLS (`29` `FORCE RLS` Tables):**
   - `fn_gps_resolve_tcp_device_by_imei(TEXT)` (`migration 20261220000001`) and `fn_gps_resolve_active_webhook_integration` / `fn_gps_list_active_organization_ids` run under `NOLOGIN` owner `fleetos_auth_definer`, executable ONLY by `fleetos_auth`, explicitly denied (`SQLSTATE 42501`) to `fleetos_app` (`tenant-rls.integration.spec.ts` verified in `Run #65`).
   - Fails closed (`null`) if `0` or `>1` active matching IMEIs exist across tenants, or if organization is `SUSPENDED` / integration `status !== 'ACTIVE'`.
   - All telemetry inserts, geofence evaluations, dead-letter writes/replays (`ST1-02`/`ST1-03`), and sweeper updates (`D-03`/`D-07`) execute inside `prisma.runInTenantTransaction(organizationId, ...)` under `fleetos_app` with strict `fn_current_tenant_id()`.
2. **Webhook Authenticity, Raw Bytes & Replay Prevention:**
   - Express `captureRawRequestBody` (`256 KB` cap on `/api/v1/gps/webhooks/:configId`) supplies exact raw bytes to timing-safe HMAC-SHA256 verification (`GENERIC_WEBHOOK`, `THIRD_PARTY_WEBHOOK`, `SAMSARA`).
   - Replay keys (`webhook_receipts`) commit inside the same tenant transaction as telemetry ingestion or BullMQ enqueue (rolling back on queue outage), and reject duplicates with `P2002 -> HTTP 401` (`webhook-security.spec.ts` `5/5`, live PG E2E `Run #65`).
3. **No False Acknowledgements or Stale Deduplication (`D-06` P0):**
   - `TcpTelemetryGateway` never writes `BoundedPacketDeduplicator` or sends `ACK = N` unless persistence/enqueue durably succeeds for all decoded records (`persistedOrDuplicateCount === decoded.readings.length`).
   - Unpaired devices (`vehicleId === null`) fail closed (`ACK = 0`) in both inline AND BullMQ queue modes (`teltonika-tcp-gateway.spec.ts` `10/10`).
   - Repeated malformed packets (`>= 5`) tear down the socket cleanly; per-connection packet limits (`TCP_INGEST_MAX_PACKETS_PER_MINUTE`) and handshake/idle timeouts guard against socket starvation.
4. **Outbound SSRF & Secret Redaction:**
   - `oem-http-client.ts` blocks RFC1918/loopback/CGNAT/link-local/decimal/hex/IPv6-mapped addresses, prohibits HTTP redirects (`redirect: 'error'`), and pins validated DNS results at `node:http`/`node:https` socket connect (`AUDIT-NEW-28`).
   - All credentials (`webhookSecret`, `apiToken`, `password`, `sessionId`) encrypt with AES-256-GCM AEAD (`${organizationId}:${providerCode}`), key rotation metadata (`v2:<keyId>:`), zero exposure in API responses/`syncCursorJson`/`audit_logs`, and sanitized error messages (`sanitizeConnectionErrorMessage`).
5. **Supply Chain & CI/CD Security Gates (`AUDIT-NEW-29`, `31`–`33`):**
   - `Run #65` (`52547708619` on `ddea8c8`) confirmed `trivy-api` & `trivy-web` passed (`critical=0(fixable=0), high=0(fixable=0)`) on both API & Web containers and `0` crit / `0` high prod dependencies on `@fleetos/api`, `@fleetos/web`, `@fleetos/shared-types`, and `@fleetos/map-core` (Dockerfiles isolate API/Web builds cleanly from `@fleetos/mobile`).
   - Transitive `node-forge@1.4.4 -> 1.6.0` was cleanly verified clean within `@expo/cli`'s `^1.3.3` range (`package-lock.json`); `tar@7.5.24` (`@expo/cli/build/src/utils/{tar,npm}.js` build CLI) & `image-size@1.2.1` (`metro/src/Assets.js:6,33` bundler) are incompatible with non-breaking overrides and require `expo@58.1.5` / `metro@0.88.0+` (`J-05`); `ci-dependency-audit.mjs` (`task-8754`) + `ci-release-gate.mjs` continue strictly enforcing `BLOCKED` exit `1` (`approvedByOwner: false`).
6. **Out-of-Scope Safety Guarantee:**
   - `SCOPE-LOCK-01` remains `DEFERRED`: zero lock/unlock, engine-cutoff, or vehicle immobilization commands exist anywhere in FleetOS.
