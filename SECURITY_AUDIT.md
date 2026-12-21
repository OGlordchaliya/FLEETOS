# FleetOS — Security Audit & Defense-in-Depth Plan

**Audit Date:** 2026-12-17 *(Reconciled from historical 2026-12-05 snapshot; see [SECURITY_FINDINGS_REPORT.md](./SECURITY_FINDINGS_REPORT.md) for full A–M security audit)*

---

## 1. Current Security Posture (Observed)

> **Historical Snapshot Notice:** The table below preserves the original 2026-12-05 Phase 1 findings alongside their remediation status. Current verified controls include Argon2id auth, rotating refresh sessions, 10-role RBAC, `29` `FORCE RLS` PostgreSQL tables, dual-role `fleetos_app` / `fleetos_auth` separation, AES-256-GCM integration credentials, raw-body HMAC webhooks, magic-byte upload validation, fail-closed AV quarantine, atomic Lua Redis throttling, and constant-time `/metrics` authentication. See [SECURITY_FINDINGS_REPORT.md](./SECURITY_FINDINGS_REPORT.md) and [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md) for current open/remediated backend findings (`AUDIT-NEW-01` – `AUDIT-NEW-18`).

### Findings Register

| ID | Severity | Finding | Location | Remediation Plan |
|---|---|---|---|---|
| SEC-01 | **CRITICAL** | ~~No authentication, session management, password hashing, or MFA implemented yet.~~ **REMEDIATED & HARDENED (Phases A/G/Backend Remediation):** Argon2id, JWT access + rotating refresh sessions with reuse detection, TOTP MFA (AES-256-GCM encrypted), account lockout, email verify/reset routes, `logout-all`, session inventory, and atomic single-use token claims (`AUDIT-NEW-01`). | `apps/api/src/auth` | Complete live SMTP E2E once SMTP relay (`K-01`) is provisioned; fix web/mobile client refresh races (`AUDIT-NEW-02`, `AUDIT-NEW-03`). |
| SEC-02 | **CRITICAL** | ~~No RBAC or multi-tenant isolation guards or PostgreSQL RLS policies exist yet.~~ **REMEDIATED & CI-VERIFIED (Phases B–K):** `JwtAuthGuard`, `TenantContextGuard`, `PermissionsGuard`, 10-role RBAC matrix, `runInTenantTransaction`, `29` `FORCE RLS` tables, and `fleetos_app`/`fleetos_auth` separation verified in CI (`49883347111`). | `apps/api/src/security`, `apps/api/prisma/migrations` | Maintain RLS regression coverage on every future migration. |
| SEC-03 | **HIGH** | ~~`ThrottlerModule` is imported in `AppModule`, but `ThrottlerGuard` is not registered globally via `APP_GUARD`.~~ **REMEDIATED (`M-04`, 2026-12-16):** `FleetOsThrottlerGuard` (atomic Lua Redis-backed, strict `req.ip`, `@SensitiveAuthThrottle()` fail-closed `503` on Redis outage in prod) + post-auth `TenantRateLimitGuard` (per-user & per-tenant verified `req.auth` quotas) registered globally via `APP_GUARD`. | `apps/api/src/common/throttle/*`, `apps/api/src/app.module.ts` | Live 2-instance NestJS + Redis integration suite (`distributed-throttle-redis.integration.spec.ts`) wired into CI. |
| SEC-04 | **HIGH** | ~~Express JSON/URL-encoded body size limits are not explicitly restricted in `main.ts`.~~ **REMEDIATED (Phase 2):** `json({ limit: '1mb' })`, `urlencoded({ limit: '1mb' })`, and `cookieParser()` configured in `main.ts`. | `apps/api/src/main.ts` | Enforce multipart upload size & MIME magic-byte checks in Documents module (Phase 4). |
| SEC-05 | **HIGH** | ~~`npm audit --omit=dev` previously flagged `5` high advisories (`ws`, `engine.io-client`, `image-size`, `tar`, `postcss`).~~ **FURTHER REMEDIATED (`M-05`, `AUDIT-NEW-24`, `2026-12-21`):** `postcss@^8.5.35` override + `vitest@^5.1.2` resolved **`postcss` (`4` GHSAs)** and **`tinypool`/`vitest` (`2` critical + `1` moderate dev GHSAs)**. Live audits: `prod` **`0` critical, `2` high, `31` moderate (`33` total)**; `full` **`0` critical, `2` high, `32` moderate (`34` total)**. **`@fleetos/api` & `@fleetos/web` have `0` critical / `0` high.** Remaining `2` highs are mobile build-time only (`image-size@1.2.1` RN/Metro, `tar@7.5.24` `@expo/cli`). See [DEPENDENCY_VULNERABILITY_REPORT.md](./DEPENDENCY_VULNERABILITY_REPORT.md). | `package.json`, `package-lock.json` | Upgrade RN/Expo SDK for `tar@8` & `image-size@2`; inspect CI Run `#49` Trivy JSON artifacts; complete external OWASP pentest before live customer launch. |
| SEC-06 | **MEDIUM** | ~~Global exception filter with safe error serialization & secret redaction is not yet configured.~~ **REMEDIATED (Phase 2):** `AllExceptionsFilter` implemented and tested to sanitize `500` errors and map Prisma errors safely. | `apps/api/src/common/filters/all-exceptions.filter.ts` | Verified by `all-exceptions.filter.spec.ts`. |
| SEC-07 | **MEDIUM** | Local `npm.ps1` execution policy fails in PowerShell (`UnauthorizedAccess`); automated scripts must invoke `npm.cmd`. | Windows host | Document `npm.cmd` in CI/local runbooks; keep repo scripts cross-platform. |
| SEC-08 | **INFO** | `.env.example` contains placeholders only; no real secrets are committed to Git. | `.env.example` | Enforce secret scanning in CI and KMS/secret manager in staging/prod. |

---

## 2. Target Security Architecture (Phase 2+)

- **Passwords & Tokens:** Argon2id hashing; 15m JWT access tokens; 7d rotating refresh tokens stored hashed (`SHA-256`) in `UserSession` with reuse detection and revocation.
- **RBAC Roles:** `PLATFORM_SUPER_ADMIN` (strictly audited), `ORG_OWNER`, `ORG_ADMIN`, `FLEET_MANAGER`, `OPERATIONS_MANAGER`, `DISPATCHER`, `MAINTENANCE_MANAGER`, `DRIVER`, `ACCOUNTANT`, `VIEWER`.
- **Credential Encryption:** Third-party GPS provider credentials encrypted with AES-256-GCM bound to `(organizationId, integrationConfigId)` AAD; never returned in API responses or logs.
- **Private Documents:** Presigned short-lived object storage URLs / authenticated streaming proxy with MIME magic-byte inspection and strict tenant ownership validation.
- **Security Test Suite (Mandatory):** Explicit negative tests for cross-tenant reads/writes, IDOR, privilege escalation, expired/revoked tokens, rate limiting, and malformed inputs.

---

## 3. Residual Risk Disclosure

No platform is completely unhackable. Remaining operational risks requiring production infrastructure controls include:
1. Cloud KMS key rotation for database and integration encryption keys.
2. Antivirus/malware scanning (e.g., ClamAV) on user-uploaded documents prior to download.
3. Edge WAF / DDoS mitigation in front of API and WebSocket endpoints.
4. Regular automated dependency CVE scanning in CI.
