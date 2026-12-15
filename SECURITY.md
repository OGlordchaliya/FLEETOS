# FleetOS — Security Architecture & Residual Risk Register

## 1. Security Posture

Security is designed as defense-in-depth across identity, tenant boundaries, transport, storage, and operational workflows. No internet-facing platform can be guaranteed completely unhackable; this document tracks both enforced controls and remaining operational risks.

**Last Reconciled:** 2026-12-15

## 2. Core Controls

- **Authentication:** Argon2id password hashing, short-lived signed JWT access tokens, rotating HTTP-only refresh tokens hashed at rest (`SHA-256`) with reuse detection, TOTP MFA (`otplib`), email verification, single-use time-bounded password reset tokens, and login/auth rate limiting.
- **Authorization, Dual-Role DB Separation & Tenant Isolation:** RBAC across 10 roles + server-derived `organizationId` + fail-closed PostgreSQL `FORCE RLS` across 26 tenant tables under restricted non-superuser `fleetos_app` (`DATABASE_URL`). Pre-tenant auth/session/lookup operations run strictly via narrow `SECURITY DEFINER` functions owned by `NOLOGIN` `fleetos_auth_definer` and executed only by `fleetos_auth` (`AUTH_DATABASE_URL`). Cross-tenant isolation is verified against real PostgreSQL in CI.
- **Secrets & Credentials:** Zero secrets in source control. Customer GPS provider credentials are validated against strict per-provider schemas (`validateProviderCredentialValues`), stored in `IntegrationConfig.credentialsEncrypted` using AES-256-GCM with AAD (`${organizationId}:${providerCode}`), and never returned in API responses or logs. Webhook secrets are additionally stored as SHA-256 hashes (`webhookSecretHash`).
- **GPS Webhook Security:** Exact raw-body byte capture (`256kb` limit on `/api/v1/gps/webhooks`), timing-safe HMAC-SHA256 verification (`GENERIC_WEBHOOK`: `x-fleetos-timestamp` + `x-fleetos-signature`; `THIRD_PARTY_WEBHOOK`: `x-webhook-timestamp` + `x-webhook-signature`), replay-window enforcement, and atomic `webhook_receipts` deduplication with rollback on processing failure.
- **Input, Transport & Log Safety:** Strict DTO schema validation (`whitelist: true`, `forbidNonWhitelisted: true`), `ParseUUIDPipe` / `ParseEnumPipe` on path/query identifiers (including `reports` `vehicleId` + 366-day range clamp), parameterized Prisma queries and tagged-template PostGIS `$queryRaw`, Helmet headers, strict CORS allowlists (wildcard `*` rejected with `credentials: true` in production), safe document MIME/size checks + tenant-scoped entity existence checks (`DB-REM-01`), and sanitized server-side 5xx logs (`AllExceptionsFilter` scrubs URI credentials and query strings via `sanitizeConnectionErrorMessage`, `SEC-REM-01`).
- **Auditability:** Immutable `AuditLog` entries for auth events, role changes, credential creation/rotation/auth failures, vehicle/driver mutations, and report exports.
- **AI Safety:** The AI Assistant runs through fixed, tenant-scoped keyword query tools enforcing `auth.permissions` without raw SQL generation or unconfirmed write execution (`H-01`–`H-05` LLM orchestration remains unstarted).
- **Remote Vehicle Control Restriction:** Immobilization, locking, and engine shutdown commands are explicitly blocked in v1 architecture.

## 3. Residual Risks & Operational Requirements

1. **Key Management:** Local `.env` encryption keys must be replaced by a cloud KMS / secret manager in staging and production.
2. **Webhook Spoofing:** Third-party GPS webhooks depend on per-tenant HMAC verification or IP allowlisting configured per provider.
3. **File Malware Scanning & Binary Storage:** Documents currently store validated metadata only; S3/MinIO upload (`F-01`), magic-byte sniffing (`F-02`), and AV scanning (`F-05`) remain pending Phase F.
4. **Distributed Rate Limiting & Edge WAF:** `@nestjs/throttler` currently uses in-memory storage (`M-04`); production deployments should add Redis throttle storage behind a CDN/WAF.
5. **Local Dev Services Exposure:** `docker-compose.yml` ports bind strictly to `127.0.0.1:` (`INFRA-REM-01`).
