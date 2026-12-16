# FleetOS — Security Audit & Defense-in-Depth Plan

**Audit Date:** 2026-12-05

---

## 1. Current Security Posture (Observed)

Because FleetOS is currently a Phase 1 scaffold, **authentication, authorization, tenant isolation, and encrypted storage are not yet implemented**. Only baseline HTTP middleware exists in `apps/api/src/main.ts` and `apps/api/src/app.module.ts`.

### Findings Register

| ID | Severity | Finding | Location | Remediation Plan |
|---|---|---|---|---|
| SEC-01 | **CRITICAL** | ~~No authentication, session management, password hashing, or MFA implemented yet.~~ **PARTIALLY REMEDIATED (Phase 2):** Argon2id, JWT access + rotating refresh sessions with reuse detection, TOTP MFA (AES-256-GCM encrypted), account lockout, and `AuthToken` schema implemented. Email verification & password reset routes still pending. | `apps/api/src/auth` | Complete email verification & password reset endpoints in Phase 3; run live DB integration tests once PostgreSQL is available. |
| SEC-02 | **CRITICAL** | ~~No RBAC or multi-tenant isolation guards or PostgreSQL RLS policies exist yet.~~ **REMEDIATED (Phase 2):** `JwtAuthGuard`, `TenantContextGuard`, `PermissionsGuard`, 10-role RBAC matrix, `runInTenantTransaction` + PostgreSQL RLS SQL policies implemented and unit-tested. | `apps/api/src/security`, `apps/api/prisma/migrations` | Verify live PostgreSQL RLS enforcement against real DB in Phase 3. |
| SEC-03 | **HIGH** | ~~`ThrottlerModule` is imported in `AppModule`, but `ThrottlerGuard` is not registered globally via `APP_GUARD`.~~ **REMEDIATED (`M-04`, 2026-12-16):** `FleetOsThrottlerGuard` (atomic Lua Redis-backed, strict `req.ip`, `@SensitiveAuthThrottle()` fail-closed `503` on Redis outage in prod) + post-auth `TenantRateLimitGuard` (per-user & per-tenant verified `req.auth` quotas) registered globally via `APP_GUARD`. | `apps/api/src/common/throttle/*`, `apps/api/src/app.module.ts` | Live 2-instance NestJS + Redis integration suite (`distributed-throttle-redis.integration.spec.ts`) wired into CI. |
| SEC-04 | **HIGH** | ~~Express JSON/URL-encoded body size limits are not explicitly restricted in `main.ts`.~~ **REMEDIATED (Phase 2):** `json({ limit: '1mb' })`, `urlencoded({ limit: '1mb' })`, and `cookieParser()` configured in `main.ts`. | `apps/api/src/main.ts` | Enforce multipart upload size & MIME magic-byte checks in Documents module (Phase 4). |
| SEC-05 | **HIGH** | `npm audit --omit=dev` reported production dependency vulnerabilities across `tar`, `postcss`, `glob`, `minimatch`, and `uuid` transitive packages; `argon2@0.43.0` also warned to upgrade to `>=0.43.1`. | `package-lock.json` | Upgrade `argon2` to `>=0.43.1` and resolve non-breaking audit fixes before staging. |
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
