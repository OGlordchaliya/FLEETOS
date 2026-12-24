# FleetOS — Remaining Security Blockers & Release Gates

**Report Date:** 2026-12-24  
**Production Verdict:** **`NO-GO FOR LIVE CUSTOMER TRAFFIC`** *(See also [PRODUCTION_READINESS_REPORT.md](./PRODUCTION_READINESS_REPORT.md) and [FINAL_SECURITY_POSTURE_REPORT.md](./FINAL_SECURITY_POSTURE_REPORT.md))*

This document enumerates every security, infrastructure, and external verification blocker that **cannot** be closed solely by repository code edits in this local environment.

---

## 1. Critical / High External Security & Release Blockers

| ID | Blocker | Current Code Readiness | Required External Action / Evidence to Unblock |
|---|---|---|---|
| **`F-05`** | **Live ClamAV Malware Daemon** | `ClamAvTcpScanner` (`zINSTREAM\0`, `zPING\0`, `CLAMAV_TIMEOUT_MS`, 8 KB reply cap, port/size checks, `close` safety) + fail-closed `QUARANTINED` (`403`) + `HealthService` `antivirus` check **implemented & loopback-tested**. | Deploy live `clamd` daemon/sidecar (`AV_SCANNER=clamav`), verify `/health/ready` reports `antivirus.status=connected`, and run live EICAR detection + download-block proof. |
| **`KMS-LIVE`** *(under `A-04` / `M-05`)* | **Live Cloud KMS & Key Rotation** | Provider-neutral `KeyManagementProvider`, `EnvKeyringProvider`, `v2:<keyId>:` envelopes, zero-downtime `v1 -> v2` decrypt/rotate, fail-closed external `KMS_PROVIDER` guard **implemented & unit-tested**. | Select cloud KMS (`aws_kms` / `gcp_kms` / `azure_keyvault`), provision IAM/CMK + envelope-key SDK adapter, test key rotation & backup dump encryption in staging (**never rotate prod keys without owner authorization**). |
| **`M-05`** | **External OWASP API Top-10 Penetration Test** | Code controls hardened (RLS, RBAC, HS256 JWT pin, SSRF `redirect: 'error'`, atomic tokens, rate limiting, Trivy CI added). | Commission independent third-party penetration test against provisioned staging environment and remediate findings. |
| **`M-05` / `AUDIT-NEW-31`** | **Unapproved `@fleetos/mobile` Advisories (`tar@7.5.24`, `image-size@1.2.1`)** | `@fleetos/api` & `@fleetos/web` containers and prod dependencies are **`0 critical / 0 high`** (`jsdom@^29.1.1`/`parse5@8.1.1` also fixed -> **`0` dev highs**). Remaining `2` highs sit strictly in Expo 53 (`@expo/cli`) & RN 0.79 (`metro`) and actively **block CI `dependency-audit`/`release-gate`** (`security/owner-security-exceptions.json` `approvedByOwner: false`). | Migrate to Expo SDK 58+/RN 0.89+ (`J-05`) OR record explicit Project Owner approval + expiry inside `security/owner-security-exceptions.json`. |
| **`D-06`** | **GPS TCP TLS/mTLS Deployment & Physical Hardware** | `TcpTelemetryService` off by default, prod non-loopback guard + acknowledgement warning, shorter `handshakeTimeoutMs` (`10s`), post-durability dedup/`ACK=0`, `fn_gps_resolve_tcp_device_by_imei`. | Terminate TLS/mTLS via proxy (Envoy/HAProxy/NLB) or private cellular APN/VPN + firewall ACLs + client-cert/source-IP mitigation for IMEI spoofing. Supply physical tracker label, firmware, protocol manual, and 5+ raw captures. |
| **`D-04` / `D-05`** | **Live Samsara & MyGeotab Sandboxes** | Adapters, SSRF `redirect: 'error'`, cursor/hex-version sanitization, failed-sync preservation, encrypted credential rotation unit/mock-HTTP verified. | Supply official Samsara API token / webhook `secretKey` and MyGeotab test DB credentials; verify live sync & webhook ingestion in staging. |
| **`M-06`** | **Staging Rollout, Secrets Manager, TLS & Off-Host Backups** | Runbooks & rollback SQL (`rollback-*.sql`) + strict `.sha256` restore drill (`M-01` CI-verified) exist. | Provision cloud staging, secret manager, `sslmode=verify-full` Postgres, `rediss://` Redis, HTTPS S3/R2, WAF/DDoS, encrypted off-site backups, and execute rollback drill. |
| **`K-01`** | **Live TLS/AUTH SMTP Relay** | `MailerService` refuses plaintext SMTP in production unless explicitly allowed. | Provision SMTP relay + DKIM/SPF/DMARC and execute live verification/reset/invite email test. |
| **`K-04` / `H-01`** | **Billing Gateway & Live LLM Key** | Entitlements enforce subscription status/trial expiry; AI runs deterministic tools when `AI_PROVIDER=none`. | Provision payment processor webhook secret (`K-04`) and AI provider key (`H-01`) if commercialized at launch. |

---

## 2. Out-of-Scope Code Items Flagged (Not Modified in This Security Pass)

- **`AUDIT-NEW-10`, `AUDIT-NEW-29` & `AUDIT-NEW-30`:** Mobile `OfflineActionQueue` AsyncStorage persistence (`AUDIT-NEW-10`) remains open; isolated 7-job CI verification (`AUDIT-NEW-29`) and CI API container boot smoke (`AUDIT-NEW-30`) await **Run `#54`**. `AUDIT-NEW-02`, `03`, `24`, `27`, and `28` are **`VERIFIED`**.
- **`L-01` – `L-05`:** Playwright E2E, measured load/5k-vehicle PostGIS/WebSocket storm benchmarks, and `axe-core` accessibility audit.
- **`B-12` (`ACCEPTED_RISK`):** Local Windows workstation lacks Docker, `psql`, Redis, MinIO, and ClamAV (all 27 live DB/Redis/MinIO tests run in GitHub Actions CI).
- **`SCOPE-LOCK-01` (`DEFERRED`):** Remote vehicle lock/unlock/immobilization/engine-cutoff commands explicitly remain **out of scope (`0` code)** pending separate authorization, OEM approval, and safety certification.
- **Governance:** Explicit Project Owner `ACCEPTED` sign-off remains pending for Phase C and Phase D Stage 2.
