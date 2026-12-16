# FleetOS — Security Architecture & Residual Risk Register

## 1. Security Posture

Security is designed as defense-in-depth across identity, tenant boundaries, transport, storage, and operational workflows. No internet-facing platform can be guaranteed completely unhackable; this document tracks both enforced controls and remaining operational risks.

**Last Reconciled:** 2026-12-16

## 2. Core Controls

- **Authentication:** Argon2id password hashing, short-lived signed JWT access tokens, rotating HTTP-only refresh tokens hashed at rest (`SHA-256`) with reuse detection, TOTP MFA (`otplib`), email verification, single-use time-bounded password reset tokens, and login/auth rate limiting.
- **Authorization, Dual-Role DB Separation & Tenant Isolation:** RBAC across 10 roles + server-derived `organizationId` + fail-closed PostgreSQL `FORCE RLS` across 29 tenant tables (`26` CI-verified in Run `49600185830` plus 3 additive unpushed tables: `ai_usage_records`, `report_export_jobs`, and `notification_preferences`) under restricted non-superuser `fleetos_app` (`DATABASE_URL`). Pre-tenant auth/session/lookup operations run strictly via narrow `SECURITY DEFINER` functions owned by `NOLOGIN` `fleetos_auth_definer` and executed only by `fleetos_auth` (`AUTH_DATABASE_URL`). Cross-tenant isolation is verified against real PostgreSQL in CI for the 26 baseline tables; the 3 new tables await authorized CI push.
- **Secrets & Credentials:** Zero secrets in source control. Customer GPS provider credentials are validated against strict per-provider schemas (`validateProviderCredentialValues`), stored in `IntegrationConfig.credentialsEncrypted` using AES-256-GCM with AAD (`${organizationId}:${providerCode}`), and never returned in API responses or logs. Webhook secrets are additionally stored as SHA-256 hashes (`webhookSecretHash`).
- **GPS Webhook Security:** Exact raw-body byte capture (`256kb` limit on `/api/v1/gps/webhooks`), timing-safe HMAC-SHA256 verification (`GENERIC_WEBHOOK`: `x-fleetos-timestamp` + `x-fleetos-signature`; `THIRD_PARTY_WEBHOOK`: `x-webhook-timestamp` + `x-webhook-signature`), replay-window enforcement, and atomic `webhook_receipts` deduplication with rollback on processing failure.
- **Input, Transport & Log Safety:** Strict DTO schema validation (`whitelist: true`, `forbidNonWhitelisted: true`), `ParseUUIDPipe` / `ParseEnumPipe` on path/query identifiers (including `reports` `vehicleId` + 366-day range clamp), parameterized Prisma queries and tagged-template PostGIS `$queryRaw`, Helmet headers, strict CORS allowlists (wildcard `*` rejected with `credentials: true` in production), safe document MIME/size checks + tenant-scoped entity existence checks (`DB-REM-01`), and sanitized server-side 5xx logs (`AllExceptionsFilter` scrubs URI credentials and query strings via `sanitizeConnectionErrorMessage`, `SEC-REM-01`).
- **Auditability:** Immutable `AuditLog` entries for auth events, role changes, credential creation/rotation/auth failures, vehicle/driver mutations, and report exports.
- **Document Security (Phase F / M-03):** Dedicated `15mb` JSON parser strictly on `/api/v1/documents/upload` (global stays `1mb`); binary magic-byte checks reject PE/ELF/Mach-O/shebang executables and MIME mismatches (`F-02`); private tenant-prefixed S3/MinIO storage with traversal rejection, `headObject` existence checks, compensating orphan cleanup on DB failure, delete-before-DB consistency, and short-lived (`30–900s`) SigV4 `attachment` pre-signed URLs sanitizing `..` (`F-03`, `M-03`); fail-closed antivirus quarantine (`AV_SCANNER=none|clamav`, `403` download block unless `CLEAN`, `F-05`).
- **AI Safety (Phase H):** Prompt-injection, SQL, secret-extraction, cross-tenant, and restricted PII guardrails (`H-03`), server-controlled allowlisted read-only `AiToolRegistry` enforcing `auth.permissions` independently of the LLM (`H-02`), and monthly per-user/per-org quotas (`H-04`).
- **Distributed Throttling & Observability (Phase M / M-02 / M-04):** Atomic Lua `RedisThrottlerStorage` (zero immortal keys, `sharedClient` reconnect on `'end'`, `auth` fail-closed `503` outage policy in production when Redis is configured), `FleetOsThrottlerGuard` (strict `req.ip` honoring explicit `TRUST_PROXY` only — never arbitrary `X-Forwarded-For` headers), post-auth `TenantRateLimitGuard` (verified `req.auth` per-user/per-tenant quotas), `CorrelationMiddleware` (`x-request-id` propagated to `AllExceptionsFilter` JSON/5xx logs + query/fragment/CR/LF-stripped JSON access logs), bounded Prometheus cardinality + `METRICS_SCRAPE_TOKEN`-gated `/api/v1/metrics` (`Cache-Control: no-store`).
- **Remote Vehicle Control Restriction:** Immobilization, locking, and engine shutdown commands are explicitly blocked in v1 architecture.

## 3. Residual Risks & Operational Requirements

1. **Key Management:** Local `.env` encryption keys must be replaced by a cloud KMS / secret manager in staging and production.
2. **Webhook Spoofing:** Third-party GPS webhooks depend on per-tenant HMAC verification or IP allowlisting configured per provider.
3. **External Antivirus & Object Storage Verification:** Live ClamAV daemon (`F-05`) and live MinIO/S3 runtime (`F-01`) remain unverified locally pending external services.
4. **Edge WAF & Multi-Node Testing:** Application throttling should sit behind a CDN/WAF in production; multi-instance `L-04` load tests and formal pentest (`M-05`) remain pending.
5. **Local Dev Services Exposure:** `docker-compose.yml` ports bind strictly to `127.0.0.1:` (`INFRA-REM-01`).
