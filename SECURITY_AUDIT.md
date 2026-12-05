# FleetOS — Security Audit & Defense-in-Depth Plan

**Audit Date:** 2026-12-05

---

## 1. Current Security Posture (Observed)

Because FleetOS is currently a Phase 1 scaffold, **authentication, authorization, tenant isolation, and encrypted storage are not yet implemented**. Only baseline HTTP middleware exists in `apps/api/src/main.ts` and `apps/api/src/app.module.ts`.

### Findings Register

| ID | Severity | Finding | Location | Remediation Plan |
|---|---|---|---|---|
| SEC-01 | **CRITICAL** | No authentication, session management, password hashing, or MFA implemented yet. | `apps/api` | Implement Argon2id, JWT access + rotating HTTP-only refresh sessions, TOTP MFA, email verification, and password reset in Phase 2. |
| SEC-02 | **CRITICAL** | No RBAC or multi-tenant isolation guards or PostgreSQL RLS policies exist yet. | `apps/api` | Implement `TenantContextGuard`, `PermissionsGuard`, `OrganizationMembership` validation, and PostgreSQL RLS in Phase 2. |
| SEC-03 | **HIGH** | `ThrottlerModule` is imported in `AppModule`, but `ThrottlerGuard` is not registered globally via `APP_GUARD`—rate limiting is currently inactive on routes. | `apps/api/src/app.module.ts` | Register `APP_GUARD` -> `ThrottlerGuard` plus strict per-route limits on auth/login/reset endpoints in Phase 2. |
| SEC-04 | **HIGH** | Express JSON/URL-encoded body size limits are not explicitly restricted in `main.ts`. | `apps/api/src/main.ts` | Configure explicit request size caps (`express.json({ limit: '1mb' })`) and upload size caps in Phase 2. |
| SEC-05 | **HIGH** | `npm audit --omit=dev` reported **32 production dependency vulnerabilities (3 high, 29 moderate)** across `tar`, `postcss`, `glob`, `minimatch`, and `uuid` transitive packages (via `next` and `expo`). | `package-lock.json` | Run targeted non-breaking `npm audit fix` / override review, upgrade minor/patch versions, and document any upstream Expo/Next transitive constraints before staging. |
| SEC-06 | **MEDIUM** | Global exception filter with safe error serialization & secret redaction is not yet configured. | `apps/api/src/main.ts` | Add centralized `HttpExceptionFilter` stripping stack traces and sensitive fields in Phase 3. |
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
