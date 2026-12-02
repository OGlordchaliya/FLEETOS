# FleetOS — Security Architecture & Residual Risk Register

## 1. Security Posture

Security is designed as defense-in-depth across identity, tenant boundaries, transport, storage, and operational workflows. No internet-facing platform can be guaranteed completely unhackable; this document tracks both enforced controls and remaining operational risks.

## 2. Core Controls

- **Authentication:** Argon2id password hashing, short-lived signed JWT access tokens, rotating HTTP-only refresh tokens hashed at rest (`SHA-256`), TOTP MFA (`otplib`), email verification, single-use time-bounded password reset tokens, and login/auth rate limiting.
- **Authorization & Tenant Isolation:** RBAC across 8 roles + server-derived `organizationId` + PostgreSQL RLS policies. Cross-tenant isolation is explicitly tested in integration tests.
- **Secrets & Credentials:** Zero secrets in source control. Customer GPS provider credentials stored in `IntegrationConfig.credentialsEncrypted` using AES-256-GCM with authenticated data (`organizationId` + `configId`) and never serialized in API responses or logs.
- **Input & Transport Security:** Strict DTO schema validation, parameterized Prisma queries, Helmet security headers, strict CORS allowlists, CSRF protection on cookie-authenticated endpoints, safe file upload MIME/size verification with randomized storage keys.
- **Auditability:** Immutable `AuditLog` entries for auth events, role changes, credential updates, vehicle/driver mutations, and data exports.
- **AI Safety:** The AI Assistant runs through fixed, tenant-scoped query tools without raw SQL generation or unconfirmed write execution.
- **Remote Vehicle Control Restriction:** Immobilization, locking, and engine shutdown commands are explicitly blocked in v1 architecture.

## 3. Residual Risks & Operational Requirements

1. **Key Management:** Local `.env` encryption keys must be replaced by a cloud KMS / secret manager in staging and production.
2. **Webhook Spoofing:** Third-party GPS webhooks depend on per-tenant HMAC verification or IP allowlisting configured per provider.
3. **File Malware Scanning:** Uploaded documents should pass through an AV scanner (e.g., ClamAV) in production pipelines before download by other users.
4. **DDoS & Edge WAF:** Application rate limiting must sit behind a CDN/WAF in production.
