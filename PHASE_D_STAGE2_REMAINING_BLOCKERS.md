# FleetOS — Phase D Stage 2 Remaining Blockers

**Date:** 2026-12-20  
**Scope:** Phase D Stage 2 (`D-04`, `D-05`, `D-06`, `D-08`) + cross-cutting blockers affecting production go-live.

## 1. Stage 2 External Blockers (Cannot Be Resolved Without Owner/Vendor Input)

| Issue ID | Blocker | What Exists Today | Exact Requirement to Unblock |
|---|---|---|---|
| **`D-04`** | No Samsara sandbox org, API token, or webhook `secretKey`. | Real `SamsaraGpsAdapter`, cursor pagination (incl. empty page & repeated-cursor guard), base64 HMAC webhook check, unit/mock-HTTP tests, DB cursor migration. | Read-only Samsara API token, optional webhook `secretKey`, sandbox org ID, and test vehicle telemetry verification against staging PG/PostGIS. |
| **`D-05`** | No MyGeotab test database or service account credentials. | Real `GeotabGpsAdapter`, JSON-RPC `Authenticate` + SSRF-safe redirect, session renewal persistence on both sync & verify, nearest-timestamp diagnostic enrichment, unit/mock-HTTP tests. | MyGeotab sandbox DB name, service user email, password/sessionId, and live `Device`/`LogRecord`/`StatusData` verification. |
| **`D-06`** | Physical GPS device identity/protocol unconfirmed; no live tracker pointed at staging. | `TeltonikaCodec8ProtocolAdapter` (`0x08`/`0x8E`), hardened `TcpTelemetryGateway`, `TcpTelemetryService` wired in `GpsModule` (off by default), `fn_gps_resolve_tcp_device_by_imei`, loopback durability/concurrency tests. | Device label photo, manufacturer, model, firmware, protocol spec, 5+ raw captures, and 10-step bench run; if non-Teltonika (`GT06`/UDP/MQTT), implement the matched vendor decoder first. |
| **`GT06` / `UDP` / `MQTT`** | Unspecified protocol variants & unprovisioned MQTT broker/mTLS CA. | Registered explicitly as `BlockedProtocolAdapter` (zero fabricated support). | Vendor protocol manual, MQTT broker + mTLS CA + ACL topic schema. |
| **`SCOPE-LOCK-01`** | Remote vehicle locking/immobilization explicitly prohibited in v1. | Documented safety prohibition across architecture/security docs; zero command code. | Separate Project Owner authorization, OEM approval, hardware safety certification, speed=0 interlock design. |

## 2. Deployment & Platform Blockers Outside Stage 2 Scope
- **Local Windows Host (`B-12` `ACCEPTED_RISK`):** Lacks Docker, `psql`, Redis, MinIO, ClamAV, and SMTP; all `27` live integration specs run in GitHub Actions CI.
- **TCP TLS/mTLS Proxy (`D-06` prod ops):** Production TCP tracker listener requires TLS/mTLS termination proxy or private APN/VPN before enabling `TCP_INGEST_ENABLED=true`.
- **Other Phases:** `F-05` (ClamAV), `H-01` (AI key), `K-01` (live SMTP), `K-04` (billing/payment), `AUDIT-NEW-02`/`03`/`10` (web/mobile auth & offline queue), `/users` & `/documents` UI, `L-01`–`L-05` (Playwright/load/WS/a11y), `M-05` (`3` high prod advisories, Trivy, external pentest), `M-06` (staging rollout drill).
- **Governance:** Phase C and Phase D Stage 2 explicit Project Owner `ACCEPTED` signatures remain **Pending**.
