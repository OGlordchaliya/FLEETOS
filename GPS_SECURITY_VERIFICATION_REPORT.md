# FleetOS — GPS Security Verification Report (Phase D Stage 2)

**Last Updated:** 2026-12-18  
**Scope:** `D-04` (Samsara), `D-05` (MyGeotab), `D-06` (Teltonika Codec 8/8E + TCP Receiver), `D-08` (Onboarding & Credentials), and Stage 1 Ingestion Boundaries.

## 1. Security Controls Implemented & Tested

| Control | Implementation | Verification Evidence |
|---|---|---|
| **SSRF & Cleartext Prevention** | `assertAllowedOemBaseUrl()` in [oem-http-client.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/gps/adapters/oem-http-client.ts) requires `https://`, rejects embedded credentials, rejects loopback/RFC1918/metadata/private-IPv6 hosts, and enforces vendor domain allowlists (`*.samsara.com`, `*.geotab.com`), including MyGeotab `Authenticate` `result.path` redirects. | `samsara-adapter.spec.ts`, `geotab-adapter.spec.ts` |
| **Credential Encryption & Tenant AAD** | All provider credentials (`apiToken`, `webhookSecret`, `password`, `sessionId`) encrypted with AES-256-GCM using `${organizationId}:${providerCode}` AAD inside `integration_configs.credentials_encrypted`. Wrong-tenant AAD decryption fails. | `integration-onboarding.spec.ts`, `oem-sync-security.spec.ts` |
| **Secret-Free Cursor & Audit Persistence** | Additive `sync_cursor_json` stores non-secret feed cursors only; `syncIntegrationTelemetry()` explicitly strips any key matching `/secret\|token\|password\|session/i` before writing JSONB, never logs tokens/passwords/sessionIds, and never returns secrets in HTTP responses. | `oem-sync-security.spec.ts` |
| **Refreshed Session Re-Encryption** | When MyGeotab returns `InvalidUserException` and re-authenticates once, refreshed `sessionId` is re-encrypted inside `credentials_encrypted` under tenant AAD. | `geotab-adapter.spec.ts`, `oem-sync-security.spec.ts` |
| **Redacted Outbound Error Messages** | `redactTokenError()` + `sanitizeConnectionErrorMessage()` strip `Bearer`, `sessionId`, `apiToken`, `webhookSecret`, and embedded URI credentials before surfacing errors or writing logs. | `samsara-adapter.spec.ts` (`401` token omission check), `backend-remediation.spec.ts` |
| **Webhook Signature & Replay Protection** | Samsara `X-Samsara-Signature` (`v1=HMAC-SHA256(base64Decode(secretKey), "v1:" + ts + ":" + rawBody)`) verified with `timingSafeEqual`, +/-5m / +60s clock-skew checks, and atomic `webhook_receipts` replay table (`P2002`). Raw-key signing (skipping base64 decode) rejected. | `samsara-adapter.spec.ts`, `webhook-security.spec.ts` |
| **Binary TCP Auth, Bounds & Rate Limiting** | `TcpTelemetryGateway` disabled by default; enforces `maxConnections`, idle timeout, `64 KB` max frame cap (`2x` buffer cap), per-socket rate limit, 15-digit Luhn IMEI handshake, `authorizeProtocolDevice()` tenant/transport/status checks, `CRC-16/IBM` verification, `N1 === N2`, `(0,0)` & skew rejection, and `BoundedPacketDeduplicator`. | `teltonika-tcp-gateway.spec.ts` (real loopback TCP socket), `protocol-ingestion.spec.ts` |
| **Cross-Tenant Sync & Device Ownership** | `syncIntegrationDevices()` and `syncIntegrationTelemetry()` run inside `runInTenantTransaction()`, require `INTEGRATIONS_MANAGE`, enforce `assertGpsDeviceQuota()` per created device, reject foreign integration IDs (`404`), and skip identifiers already bound to another integration config (no hijacking). | `oem-sync-security.spec.ts`, `integration-onboarding.spec.ts` |
| **Strict Fail-Closed Unsigned Webhooks** | Samsara configurations created without `webhookSecret` reject inbound `POST /gps/webhooks/:id` requests cleanly with `401 Unauthorized` and audit `GPS_WEBHOOK_AUTH_FAILED`. | `gps.service.ts` lines `1011-1027` |

## 2. Residual Security Gaps / External Requirements
- **Live TLS Termination for TCP Gateway:** `TcpTelemetryGateway` handles plain TCP framing (`node:net`); production internet-facing tracker ingestion must run behind TLS termination (or mTLS proxy) + network ACLs and dedicated worker deployment (`TCP_INGEST_ENABLED=true` is intentionally off by default in the API process).
- **Real Provider Penetration & Sandbox Testing:** Samsara (`D-04`) and MyGeotab (`D-05`) webhook/API security flows have not yet been executed against live vendor sandboxes.
- **Physical Device Auth:** Hardware-specific auth (e.g., mutual TLS certs vs IMEI-only handshakes) must be confirmed once the Project Owner identifies the physical tracker model (`D-06`). IMEI alone is spoofable on untrusted networks; TLS/VPN/private APN or per-device secrets are recommended in production.
- **Platform Dependency Advisories (`M-05`):** Existing `3` high npm advisories (`tar`, `image-size`, `postcss`), Trivy container scanning, and external pentest remain tracked separately under `M-05`.
