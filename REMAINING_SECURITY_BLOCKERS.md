# FleetOS — Remaining Security Blockers & Release Gates

**Report Date:** 2026-12-21  
**Production Verdict:** **`NO-GO FOR LIVE CUSTOMER TRAFFIC`**

This document enumerates every security, infrastructure, and external verification blocker that **cannot** be closed solely by repository code edits in this local environment.

---

## 1. Critical / High External Security & Release Blockers

| ID | Blocker | Current Code Readiness | Required External Action / Evidence to Unblock |
|---|---|---|---|
| **`F-05`** | **Live ClamAV Malware Daemon** | `ClamAvTcpScanner` (`zINSTREAM\0`, `zPING\0`, `CLAMAV_TIMEOUT_MS`, 8 KB reply cap, port/size checks, `close` safety) + fail-closed `QUARANTINED` (`403`) + `HealthService` `antivirus` check **implemented & loopback-tested**. | Deploy live `clamd` daemon/sidecar (`AV_SCANNER=clamav`), verify `/health/ready` reports `antivirus.status=connected`, and run live EICAR detection + download-block proof. |
| **`KMS-LIVE`** *(under `A-04` / `M-05`)* | **Live Cloud KMS & Key Rotation** | Provider-neutral `KeyManagementProvider`, `EnvKeyringProvider`, `v2:<keyId>:` envelopes, zero-downtime `v1 -> v2` decrypt/rotate, fail-closed external `KMS_PROVIDER` guard **implemented & unit-tested**. | Select cloud KMS (`aws_kms` / `gcp_kms` / `azure_keyvault`), provision IAM/CMK + envelope-key SDK adapter, test key rotation & backup dump encryption in staging (**never rotate prod keys without owner authorization**). |
| **`M-05`** | **External OWASP API Top-10 Penetration Test** | Code controls hardened (RLS, RBAC, HS256 JWT pin, SSRF `redirect: 'error'`, atomic tokens, rate limiting, Trivy CI added). | Commission independent third-party penetration test against provisioned staging environment and remediate findings. |
| **`M-05`** | **`2` Remaining Mobile Build-Time High Advisories (`tar`, `image-size`)** | `@fleetos/api` and `@fleetos/web` are **`0 critical / 0 high`** after `postcss@^8.5.35` and `vitest@^5.1.2`. | Schedule Expo SDK (`54+`/`55+`) & React Native upgrade sprint, OR record explicit Project Owner risk acceptance while pinned on Expo 53. |
| **`M-05`** | **Trivy Base Image Findings Triage** | Digest-pinned `aquasec/trivy:0.77.0` scan wired in `.github/workflows/ci.yml` (Run `#49` pending push). | Review uploaded `trivy-container-reports` JSON artifacts after Run `#49` and address any reported Alpine/npm `HIGH` or `CRITICAL` findings. |
| **`D-06`** | **GPS TCP TLS/mTLS Deployment & Physical Hardware** | `TcpTelemetryService` off by default, prod non-loopback guard + acknowledgement warning, shorter `handshakeTimeoutMs` (`10s`), post-durability dedup/`ACK=0`, `fn_gps_resolve_tcp_device_by_imei`. | Terminate TLS/mTLS via proxy (Envoy/HAProxy/NLB) or private cellular APN/VPN + firewall ACLs + client-cert/source-IP mitigation for IMEI spoofing. Supply physical tracker label, firmware, protocol manual, and 5+ raw captures. |
| **`D-04` / `D-05`** | **Live Samsara & MyGeotab Sandboxes** | Adapters, SSRF `redirect: 'error'`, cursor/hex-version sanitization, failed-sync preservation, encrypted credential rotation unit/mock-HTTP verified. | Supply official Samsara API token / webhook `secretKey` and MyGeotab test DB credentials; verify live sync & webhook ingestion in staging. |
| **`M-06`** | **Staging Rollout, Secrets Manager, TLS & Off-Host Backups** | Runbooks & rollback SQL (`rollback-*.sql`) + strict `.sha256` restore drill (`M-01` CI-verified) exist. | Provision cloud staging, secret manager, `sslmode=verify-full` Postgres, `rediss://` Redis, HTTPS S3/R2, WAF/DDoS, encrypted off-site backups, and execute rollback drill. |
| **`K-01`** | **Live TLS/AUTH SMTP Relay** | `MailerService` refuses plaintext SMTP in production unless explicitly allowed. | Provision SMTP relay + DKIM/SPF/DMARC and execute live verification/reset/invite email test. |
| **`K-04` / `H-01`** | **Billing Gateway & Live LLM Key** | Entitlements enforce subscription status/trial expiry; AI runs deterministic tools when `AI_PROVIDER=none`. | Provision payment processor webhook secret (`K-04`) and AI provider key (`H-01`) if commercialized at launch. |

---

## 2. Out-of-Scope Code Items Flagged (Not Modified in This Security Pass)

- **`AUDIT-NEW-02` / `AUDIT-NEW-03` / `AUDIT-NEW-10`:** Web/mobile concurrent refresh-token mutexes & mobile offline queue persistence (separate frontend/mobile sprint).
- **`L-01` – `L-05`:** Playwright E2E, measured load/5k-vehicle PostGIS/WebSocket storm benchmarks, and `axe-core` accessibility audit.
- **`B-12` (`ACCEPTED_RISK`):** Local Windows workstation lacks Docker, `psql`, Redis, MinIO, and ClamAV (all 27 live DB/Redis/MinIO tests run in GitHub Actions CI).
- **`SCOPE-LOCK-01` (`DEFERRED`):** Remote vehicle lock/unlock/immobilization/engine-cutoff commands explicitly remain **out of scope (`0` code)** pending separate authorization, OEM approval, and safety certification.
- **Governance:** Explicit Project Owner `ACCEPTED` sign-off remains pending for Phase C and Phase D Stage 2.
