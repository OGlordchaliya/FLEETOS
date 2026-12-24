# FleetOS — Security Remediation Report

**Date:** 2026-12-24  
**Repository:** `OGlordchaliya/FLEETOS` (`main`, verified green **Run `#51` / `ce32096`**, plus post-`ce32096` security/CI closure awaiting **Run `#52`**)  
**Scope:** Security hardening, dependency/container scanning, credential audit, auth/Web/Mobile single-flight refresh mutexes, concurrent password-reset serialization, DNS-pinned SSRF protection, and CI/CD reliability. **No Phase E features; zero vehicle lock/immobilization code.**

---

## 1. Before-and-After Remediation Matrix

| Area / Finding | Before (`c44f26f` / Run `#48`) | After (`2026-12-21` Pass) | Files Modified / Created | Status |
|---|---|---|---|---|
| **Dependencies (`M-05`, `AUDIT-NEW-24`)** | Prod `35` (`3` high, `0` crit); Full `39` (`3` high, `2` crit) | Prod **`21` (`2` high, `0` crit)**; Full **`24` (`4` high, `0` crit)** (`@fleetos/api` & `@fleetos/web` **`0` crit / `0` high** prod; mobile `tar`/`image-size` + dev `jsdom`/`parse5` remain) | `package.json`, `package-lock.json`, `DEPENDENCY_VULNERABILITY_REPORT.md` | **Verified** (`0` crit; `4` non-API/Web highs documented) |
| **Web & API Container Runners & Trivy (`AUDIT-NEW-11`, `AUDIT-NEW-19`, `M-05`)** | No `.dockerignore`; Run `#49` Trivy found `crit=1, high=37` per image | Root `.dockerignore`, `apk upgrade --no-cache`, stripped `npm`/`corepack`/`yarn` -> **Run `#51` (`51608110313`) Trivy `critical=0, high=0` on BOTH API & Web** + live Web HTTP `200` | `.dockerignore`, `apps/{api,web}/Dockerfile`, `.github/workflows/ci.yml` | **Verified (`Run #51`: `0/0`)** |
| **Auth Refresh & Concurrent Password Reset (`AUDIT-NEW-02`, `03`, `25`, `26`, `27`)** | Server refresh race, concurrent reset multiple active tokens, no Web/Mobile refresh mutexes, `reports/page.tsx` double refresh, mobile `hydrate()` discarding rotated token | Server atomic `updateMany` refresh (`25`), `SUSPENDED` org block (`26`), user-row lock + prior-token cleanup on password reset (`27`), Web `refreshAccessTokenSingleFlight` (`02`), Mobile `refreshMobileTokensSingleFlight` + `AbortController` + `hydrate()` persistence (`03`) | `apps/api/src/auth/*`, `apps/web/src/lib/*`, `apps/web/src/app/reports/page.tsx`, `apps/mobile/src/lib/*`, regression specs | **Verified Locally (`task-6910`)** *(Live PG `AUDIT-NEW-27` in Run `#52`)* |
| **OEM SSRF & DNS Rebinding Protection (`AUDIT-NEW-21`, `AUDIT-NEW-28`)** | Static URL parse only without `redirect: 'error'` or DNS IP pinning | `redirect: 'error'`, CGNAT/mapped-IPv6/decimal-hex blocks, **`resolveAndAssertPublicHost` + DNS-pinned `node:http`/`node:https` socket transport** (`SNI`, `rejectUnauthorized: true`, `3xx` abort) | `apps/api/src/gps/adapters/oem-http-client.ts`, `apps/api/test/gps/oem-sync-security.spec.ts` | **Verified (`5/5`, real loopback socket)** |
| **CI Workflow Independent Gating & Separate Trivy Summaries (`AUDIT-NEW-12`, `AUDIT-NEW-29`)** | Single sequential fail-fast chain skipped Docker/Trivy/M-01 on earlier failures | SHA-pinned actions + `if: ${{ !cancelled() && ... }}` independent execution for Docker/Trivy/artifact upload/`M-01` (zero `continue-on-error`) + API `main.js` check + split API/Web Trivy summaries | `.github/workflows/ci.yml` | **Implemented (`Run #52` pending)** |
| **Cloud KMS & Key Rotation (`AUDIT-NEW-23`)** | Single static `v1:` key only; no `KeyManagementProvider`, key ID, or rotation helper | Added `KeyManagementProvider`, `EnvKeyringProvider`, `v2:<keyId>:` envelopes, backward-compat `v1:` decrypt, `rotateEncryptedSecret()`, `needsRotation()`, fail-closed external `KMS_PROVIDER` guard | `apps/api/src/common/crypto/encryption.service.ts`, `apps/api/src/common/config/security.config.ts`, `apps/api/test/security/encryption.service.spec.ts` | **Implemented** (`6/6` unit; live KMS **`BLOCKED`**) |
| **ClamAV Hardening (`AUDIT-NEW-22`, `F-05`)** | Hardcoded timeout, unbounded TCP response buffer, no `zPING` health check, no `close` fallback | `CLAMAV_TIMEOUT_MS`, port `1..65535` check, `MAX_DOCUMENT_BYTES` guard, `8 KB` response cap, control-char scrub, `close` safety, `zPING`/`PONG` `checkHealth()` wired into `HealthService` (`503` if enabled & unreachable) | `apps/api/src/documents/virus-scanner.interface.ts`, `apps/api/src/health/health.service.ts`, `apps/api/test/fleet/documents-storage-av.spec.ts`, `apps/api/test/health.service.spec.ts` | **Implemented** (`6/6` + `7/7` unit; live `clamd` **`BLOCKED`**) |
| **TCP GPS Exposure & Slowloris (`D-06`)** | 60s timeout even before IMEI auth; silent prod acknowledgement flag | Added shorter pre-auth `handshakeTimeoutMs` (`10s` default) + explicit prod warning clarifying `TCP_INGEST_TLS_TERMINATED_EXPLICITLY` is NOT TLS | `apps/api/src/gps/adapters/tcp-telemetry-gateway.ts`, `apps/api/src/gps/tcp-telemetry.service.ts`, `apps/api/test/gps/teltonika-tcp-gateway.spec.ts` | **Verified** (`8/8` loopback; physical HW & TLS proxy **`BLOCKED`**) |
| **CI/CD Evidence & Docs (`AUDIT-NEW-18`)** | ZIP 18 cited pending Run `#49` | Reconciled Runs `#39`–`#49` directly from GitHub REST API + published all 12 security/CI/readiness reports | `CI_CD_EVIDENCE_RECONCILIATION_REPORT.md` + 11 companion reports | **Verified** *(Run `#50` post-push pending)* |

---

## 2. Preserved Security Strengths Confirmed via Source Inspection
- Zero `.env` files committed (only `.env.example`).
- Zero `$queryRawUnsafe` / `$executeRawUnsafe` / `dangerouslySetInnerHTML` / JS `eval(` / `new Function` / `localStorage.setItem` / `sessionStorage.setItem` in source (`redis.eval(...)` executes static Lua throttle script only).
- `29` `FORCE RLS` PostgreSQL tables + dual-role `fleetos_app` / `fleetos_auth` separation + `fn_gps_resolve_tcp_device_by_imei` (`42501` denied to `fleetos_app`).
- Argon2id passwords, rotating SHA-256 refresh sessions, TOTP MFA, atomic `updateMany` single-use tokens (`AUDIT-NEW-01`), fail-closed RBAC & `SuperAdminGuard`.
- Note documented without altering mock compatibility: `TenantContextGuard` falls back to static `getPermissionsForRole(role)` when DB `role.permissions` is empty — revisit during custom-role management hardening.
- `SCOPE-LOCK-01` remote vehicle locking/immobilization remains **`DEFERRED`** (`0` code).
