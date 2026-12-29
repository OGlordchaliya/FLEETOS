# FleetOS — Remaining Security Blockers & Release Gates

**Report Date:** 2026-12-29  
**Production Verdict:** **`NO-GO FOR LIVE CUSTOMER TRAFFIC`** *(See also [PRODUCTION_READINESS_REPORT.md](./PRODUCTION_READINESS_REPORT.md) and [FINAL_SECURITY_POSTURE_REPORT.md](./FINAL_SECURITY_POSTURE_REPORT.md))*

This document enumerates every security, infrastructure, and external verification blocker that **cannot** be closed solely by repository code edits in this local environment.

---

## 1. Critical / High External Security & Release Blockers

| ID | Blocker | Current Code Readiness | Required External Action / Evidence to Unblock |
|---|---|---|---|
| **`F-05`** | **Live ClamAV Malware Daemon** | `ClamAvTcpScanner` (`zINSTREAM\0`, `zPING\0`, `CLAMAV_TIMEOUT_MS`, 8 KB reply cap, port/size checks, `close` safety) + fail-closed `QUARANTINED` (`403`) + `HealthService` `antivirus` check **implemented & loopback-tested**. | Deploy live `clamd` daemon/sidecar (`AV_SCANNER=clamav`), verify `/health/ready` reports `antivirus.status=connected`, and run live EICAR detection + download-block proof. |
| **`KMS-LIVE`** *(under `A-04` / `M-05`)* | **Live Cloud KMS & Key Rotation** | Provider-neutral `KeyManagementProvider`, `EnvKeyringProvider`, `v2:<keyId>:` envelopes, zero-downtime `v1 -> v2` decrypt/rotate, fail-closed external `KMS_PROVIDER` guard **implemented & unit-tested**. | Select cloud KMS (`aws_kms` / `gcp_kms` / `azure_keyvault`), provision IAM/CMK + envelope-key SDK adapter, test key rotation & backup dump encryption in staging (**never rotate prod keys without owner authorization**). |
| **`M-05`** | **External OWASP API Top-10 Penetration Test** | Code controls hardened (RLS, RBAC, HS256 JWT pin, SSRF `redirect: 'error'`, atomic tokens, rate limiting, Trivy CI added). | Commission independent third-party penetration test against provisioned staging environment and remediate findings. |
| **`M-05` / `AUDIT-NEW-31`** | **Unapproved `@fleetos/mobile` Advisories (`tar@7.5.24`, `image-size@1.2.1`)** | `@fleetos/api` & `@fleetos/web` containers and prod dependencies are **`0 critical / 0 high`** (`node-forge@1.6.0` & `jsdom@^29.1.1`/`parse5@8.1.1` fixed -> `0` dev highs). Remaining `2` highs sit strictly under `expo@53.0.27 > @expo/cli@0.24.24 > tar@7.5.24` (`expo@55.0.32+` needed; `expo@54` still pins `tar@^7.5.2`) and `react-native@0.79.2 > metro@0.82.5 > image-size@1.2.1` (`metro@0.88.2+` / `expo@58.1.5` / `RN 0.89.1` needed because `expo@55`/`RN 0.81.6`/`metro@0.87.0` still pin `image-size@^1.0.2`; `java`/`adb`/`gradle`/`xcodebuild`/`eas` `NOT_INSTALLED`; `expo export` fails on missing `expo-router` transitive peer `query-string`). Strict 11-field matcher (`AUDIT-NEW-32`, `task-9173`) & **CI Runs `#54`–`#66`** actively block release (`approvedByOwner: false`). | Complete verified Expo SDK 58+/RN 0.89.1 migration w/ Android/iOS build checks (`J-05`) OR record explicit Project Owner approval + future `expiresAt` inside `security/owner-security-exceptions.json`. |
| **`D-06` (`AUDIT-NEW-35`, `AUDIT-NEW-36`)** | **GPS TCP TLS/mTLS Deployment & Physical Hardware** | `TcpTelemetryService` off by default, prod non-loopback guard, `handshakeTimeoutMs` (`10s`), post-durability dedup/`ACK=0`, `fn_gps_resolve_tcp_device_by_imei`, native `node:tls` TLS 1.2+/mTLS w/ Option A hot-reload policy immutability, serialized `restartListener()` concurrency lock, overlap pre-bind, bounded client draining, same-port rollback, shutdown abort, & `HealthService` `tcpIngest` `validated`/`operationallyReady` readiness (`10/10` + `8/8` `task-9164`, **CI Run `#66`**). | Terminate TLS/mTLS via deployed proxy/VPN or native listener + firewall ACLs + client-cert/source-IP mitigation for IMEI spoofing. Supply physical tracker label, firmware, protocol manual, and 5+ raw captures. |
| **`D-04` / `D-05`** | **Live Samsara & MyGeotab Sandboxes** | Adapters, SSRF `redirect: 'error'`, cursor/hex-version sanitization, failed-sync preservation, encrypted credential rotation unit/mock-HTTP verified. | Supply official Samsara API token / webhook `secretKey` and MyGeotab test DB credentials; verify live sync & webhook ingestion in staging. |
| **`M-06`** | **Staging Rollout, Secrets Manager, TLS & Off-Host Backups** | Runbooks & rollback SQL (`rollback-*.sql`) + strict `.sha256` restore drill (`M-01` CI-verified) exist. | Provision cloud staging, secret manager, `sslmode=verify-full` Postgres, `rediss://` Redis, HTTPS S3/R2, WAF/DDoS, encrypted off-site backups, and execute rollback drill. |
| **`K-01`** | **Live TLS/AUTH SMTP Relay** | `MailerService` refuses plaintext SMTP in production unless explicitly allowed. | Provision SMTP relay + DKIM/SPF/DMARC and execute live verification/reset/invite email test. |
| **`K-04` / `H-01`** | **Billing Gateway & Live LLM Key** | Entitlements enforce subscription status/trial expiry; AI runs deterministic tools when `AI_PROVIDER=none`. | Provision payment processor webhook secret (`K-04`) and AI provider key (`H-01`) if commercialized at launch. |

---

## 2. Out-of-Scope Code Items Flagged (Not Modified in This Security Pass)

- **`AUDIT-NEW-10`:** Mobile `OfflineActionQueue` `AsyncStorage` persistence (`AUDIT-NEW-10`) remains **`OPEN`**. Meanwhile, **`AUDIT-NEW-02`, `03`, `24`–`30`, `32`, `33` (`Runs #57`–`#66`), `34`, `35` (`task-9164` & Runs `#65`–`#66`), and `36` (`task-9164` & Run `#66`) are all `VERIFIED`**.
- **`L-01` – `L-05`:** Playwright E2E, measured load/5k-vehicle PostGIS/WebSocket storm benchmarks, and `axe-core` accessibility audit.
- **`B-12` (`ACCEPTED_RISK`):** Local Windows workstation lacks Docker, `psql`, Redis, MinIO, and ClamAV (all 27 live DB/Redis/MinIO tests run in GitHub Actions CI).
- **`SCOPE-LOCK-01` (`DEFERRED`):** Remote vehicle lock/unlock/immobilization/engine-cutoff commands explicitly remain **out of scope (`0` code)** pending separate authorization, OEM approval, and safety certification.
- **Governance:** Explicit Project Owner `ACCEPTED` sign-off remains pending for Phase C and Phase D Stage 2.
