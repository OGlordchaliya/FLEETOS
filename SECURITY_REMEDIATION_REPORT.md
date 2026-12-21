# FleetOS — Security Remediation Report

**Date:** 2026-12-21  
**Repository:** `OGlordchaliya/FLEETOS` (`main`, baseline `c44f26f2e21a2d04c8c04cb0ae4c4e74334ed4df` / CI Run `#48`)  
**Scope:** Security hardening, dependency/container scanning, credential audit, auth/SSRF/KMS/ClamAV/TCP defense-in-depth, and CI/CD evidence reconciliation. **No Phase E features; zero vehicle lock/immobilization code.**

---

## 1. Before-and-After Remediation Matrix

| Area / Finding | Before (`c44f26f` / Run `#48`) | After (`2026-12-21` Pass) | Files Modified / Created | Status |
|---|---|---|---|---|
| **Dependencies (`M-05`, `AUDIT-NEW-24`)** | Prod `35` (`3` high, `0` crit); Full `39` (`3` high, **`2` crit**: `tinypool`/`vitest`) | Prod **`33` (`2` high, `0` crit)**; Full **`34` (`2` high, `0` crit)** — `postcss` & `tinypool`/`vitest` resolved | `package.json`, `package-lock.json`, `apps/{api,web}/package.json`, `packages/map-core/package.json`, `apps/web/vitest.config.ts` | **Remediated** (`2` mobile build-time highs remain documented) |
| **Docker Build Context (`AUDIT-NEW-19`)** | **No root `.dockerignore`** (`.env*`/`.git` sent to build context) | Strict root `.dockerignore` blocks `.env*`, keys, certs, dumps, `.git`, `node_modules` | `.dockerignore` | **Implemented** *(CI verification pending Run `#49`)* |
| **Web Container Surface (`AUDIT-NEW-11`)** | `apps/web/Dockerfile` copied full dev `node_modules`, no `HEALTHCHECK` | Pruned `prod-deps` (`--omit=dev`) + `USER node` + `HEALTHCHECK` + CI build & non-root/secret-hygiene checks | `apps/web/Dockerfile`, `.github/workflows/ci.yml` | **Implemented** *(CI build & Trivy pending Run `#49`)* |
| **Trivy Container Scan & SHA-Pinned CI (`AUDIT-NEW-12`, `M-05`)** | No Trivy scan; mutable `@v4` tags (Node.js 20 deprecation warnings) | Digest-pinned `aquasec/trivy:0.77.0@sha256:6c905f47...` scanning API & Web + JSON artifact upload + exact SHA-pinned actions (`v7.0.1`, `v7.2.0`, `v7.0.2`) | `.github/workflows/ci.yml` | **Implemented** *(Run `#49` pending)* |
| **JWT Algorithm Pinning (`AUDIT-NEW-20`)** | `verifyAsync` omitted explicit `algorithms` allowlist | Pinned `algorithms: ['HS256']` on both HTTP & WebSocket verifiers | `apps/api/src/security/guards/jwt-auth.guard.ts`, `apps/api/src/gps/telemetry.gateway.ts` | **Verified** *(unit/regression)* |
| **OEM SSRF Redirect & IPv4/IPv6 Gaps (`AUDIT-NEW-21`)** | `executeOemJsonRequest` lacked `redirect: 'error'`; missed `100.64/10`, `[::ffff:...]`, decimal/hex IPv4 | Added `redirect: 'error'` + CGNAT / IPv4-mapped IPv6 / decimal-hex host blocks | `apps/api/src/gps/adapters/oem-http-client.ts`, `apps/api/test/gps/oem-sync-security.spec.ts` | **Verified** (`4/4` PASS) |
| **Cloud KMS & Key Rotation (`AUDIT-NEW-23`)** | Single static `v1:` key only; no `KeyManagementProvider`, key ID, or rotation helper | Added `KeyManagementProvider`, `EnvKeyringProvider`, `v2:<keyId>:` envelopes, backward-compat `v1:` decrypt, `rotateEncryptedSecret()`, `needsRotation()`, fail-closed external `KMS_PROVIDER` guard | `apps/api/src/common/crypto/encryption.service.ts`, `apps/api/src/common/config/security.config.ts`, `apps/api/test/security/encryption.service.spec.ts` | **Implemented** (`6/6` unit; live KMS **`BLOCKED`**) |
| **ClamAV Hardening (`AUDIT-NEW-22`, `F-05`)** | Hardcoded timeout, unbounded TCP response buffer, no `zPING` health check, no `close` fallback | `CLAMAV_TIMEOUT_MS`, port `1..65535` check, `MAX_DOCUMENT_BYTES` guard, `8 KB` response cap, control-char scrub, `close` safety, `zPING`/`PONG` `checkHealth()` wired into `HealthService` (`503` if enabled & unreachable) | `apps/api/src/documents/virus-scanner.interface.ts`, `apps/api/src/health/health.service.ts`, `apps/api/test/fleet/documents-storage-av.spec.ts`, `apps/api/test/health.service.spec.ts` | **Implemented** (`6/6` + `7/7` unit; live `clamd` **`BLOCKED`**) |
| **TCP GPS Exposure & Slowloris (`D-06`)** | 60s timeout even before IMEI auth; silent prod acknowledgement flag | Added shorter pre-auth `handshakeTimeoutMs` (`10s` default) + explicit prod warning clarifying `TCP_INGEST_TLS_TERMINATED_EXPLICITLY` is NOT TLS | `apps/api/src/gps/adapters/tcp-telemetry-gateway.ts`, `apps/api/src/gps/tcp-telemetry.service.ts`, `apps/api/test/gps/teltonika-tcp-gateway.spec.ts` | **Verified** (`8/8` loopback; physical HW & TLS proxy **`BLOCKED`**) |
| **CI/CD Evidence & Docs (`AUDIT-NEW-18`)** | ZIP 16 docs cited Run `#47` pre-push while summary cited Run `#48` | Reconciled Runs `#39`–`#48` directly from GitHub REST API + published 8 consistent reports | `CI_CD_EVIDENCE_RECONCILIATION_REPORT.md` + 7 companion reports | **Verified** *(Run `#49` post-push pending)* |

---

## 2. Preserved Security Strengths Confirmed via Source Inspection
- Zero `.env` files committed (only `.env.example`).
- Zero `$queryRawUnsafe` / `$executeRawUnsafe` / `dangerouslySetInnerHTML` / JS `eval(` / `new Function` / `localStorage.setItem` / `sessionStorage.setItem` in source (`redis.eval(...)` executes static Lua throttle script only).
- `29` `FORCE RLS` PostgreSQL tables + dual-role `fleetos_app` / `fleetos_auth` separation + `fn_gps_resolve_tcp_device_by_imei` (`42501` denied to `fleetos_app`).
- Argon2id passwords, rotating SHA-256 refresh sessions, TOTP MFA, atomic `updateMany` single-use tokens (`AUDIT-NEW-01`), fail-closed RBAC & `SuperAdminGuard`.
- Note documented without altering mock compatibility: `TenantContextGuard` falls back to static `getPermissionsForRole(role)` when DB `role.permissions` is empty — revisit during custom-role management hardening.
- `SCOPE-LOCK-01` remote vehicle locking/immobilization remains **`DEFERRED`** (`0` code).
