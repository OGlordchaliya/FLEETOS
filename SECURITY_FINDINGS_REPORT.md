# FleetOS — Security Findings Report

**Audit Date:** 2026-12-17  
**Repository / HEAD:** `OGlordchaliya/FLEETOS` (`main` @ `3ca189d`)  
**Methodology:** Source-code security review across all 18 controllers, guards, Prisma migrations, crypto/storage/queue/AI/notification services, web & mobile clients, Dockerfiles, CI YAML, and live `npm.cmd audit --omit=dev --json` (`task-5646`). **No exploit payloads or real credentials included.**

---

## 1. Verified Security Strengths (Preserved Controls)

- **Tenant Isolation & Dual-Role PostgreSQL Boundary:** `29` tenant tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` via `fn_current_tenant_id()`. `fleetos_app` has zero `EXECUTE` on pre-tenant `SECURITY DEFINER` auth functions and zero `auth_tokens` access. All `SECURITY DEFINER` functions across migrations `0004`, `0006`, `20261209000001`, and `20261215000001` pin `SET search_path` and run `REVOKE ALL ON FUNCTION`. `organizations` is intentionally non-RLS with `SELECT` granted to `fleetos_auth` exclusively for `SuperAdminGuard`-gated `AdminController` (returns zero PII/secrets).
- **Authentication, Cryptography & RBAC:** Argon2id hashing, 5-attempt lockout, AES-256-GCM AEAD credential encryption (`orgId:providerCode` AAD), TOTP MFA encrypted at rest, strict `ValidationPipe` (`whitelist`, `forbidNonWhitelisted`, `transform`), declarative `@RequirePermissions()` / `@RequireSuperAdmin()` on every protected route, fail-closed `security.config.ts` rejecting weak/placeholder secrets or identical `DATABASE_URL`/`AUTH_DATABASE_URL` in staging/production.
- **SQLi / XSS / Storage / Observability:** `0` `$queryRawUnsafe`/`$executeRawUnsafe`, `0` `dangerouslySetInnerHTML`, `0` Web Storage token writes (`localStorage`/`sessionStorage`), strict magic-byte + executable-header upload blocking, strict `org/<orgId>/` storage-key traversal checks, ASCII-sorted SigV4 presigned URLs (`attachment` disposition collapsing `..`), fail-closed `QUARANTINED` AV behavior, `METRICS_SCRAPE_TOKEN` constant-time `timingSafeEqual` check (`403` when unset), `CorrelationMiddleware` CRLF/query-string scrubbing.
- **Webhook & WebSocket Security:** `256kb` exact raw-byte HMAC-SHA256 verification (`timingSafeEqual`), `±300s`/`+60s` replay window, atomic `webhook_receipts` transaction rollback, JWT + active DB session + org match + `TELEMETRY_READ` + room-hijack disconnect on `/telemetry`, strict client-side `isValidOrganizationId` check (`C-20`), zero-token `BroadcastChannel` sync (`G-03`).
- **Rate Limiting:** Atomic Lua Redis throttler (`ATOMIC_THROTTLE_LUA`), strict `req.ip` (opt-in `TRUST_PROXY`), post-auth `TenantRateLimitGuard` using verified `req.auth`, production fail-closed `503` on sensitive `auth` routes during Redis outage.

---

## 2. Active Security Findings (Source-Verified)

| ID | Severity | CWE / Category | Affected File(s) | Technical Finding & Safe Remediation |
|---|---|---|---|---|
| **AUDIT-NEW-01** | **HIGH** *(P0)* | CWE-362 / Race Condition (Single-Use Tokens) | [auth.service.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/auth/auth.service.ts#L644-L652), [auth.service.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/auth/auth.service.ts#L734-L746), [organizations.service.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/organizations/organizations.service.ts#L218-L222) | `confirmEmailVerification()`, `confirmPasswordReset()`, and `acceptInvitation()` verify `usedAt`/`acceptedAt === null` **before** the transaction, then call `update({ where: { id } })` without checking `usedAt: null`/`acceptedAt: null`. Concurrent calls can race and execute the protected state mutation more than once. **Fix:** Replace with atomic `updateMany({ where: { id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } })` and assert `count === 1` inside `$transaction`. |
| **AUDIT-NEW-02** | **HIGH** *(P1)* | CWE-384 / Session Availability & Refresh Reuse | [api-client.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/web/src/lib/api-client.ts#L55-L73), [reports/page.tsx](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/web/src/app/reports/page.tsx#L86-L104), [auth-context.tsx](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/web/src/lib/auth-context.tsx#L106-L109) | Concurrent `401` calls send duplicate `/auth/refresh` requests with the same rotating refresh cookie; `reports/page.tsx:101` calls `refreshSession()` right after manually rotating on line 88, triggering server-side reuse detection and revoking the user's session. **Fix:** Single-flight refresh promise mutex across `api-client.ts` & `reports/page.tsx` (eliminate duplicate refresh). |
| **AUDIT-NEW-03** | **HIGH** *(P1)* | CWE-384 / Mobile Session Token Rotation Bug | [mobile-auth-context.tsx](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/mobile/src/lib/mobile-auth-context.tsx#L44-L59), [mobile-api.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/mobile/src/lib/mobile-api.ts#L76-L82) | `hydrate()` invokes `/auth/me` without `onTokensRotated`, overwriting state/SecureStore with the old revoked refresh token if startup triggered rotation. Also missing `try/catch` and timeout on `/auth/refresh` fetch. **Fix:** Pass `onTokensRotated` + add single-flight mutex, `try/catch`, and `AbortSignal.timeout`. |
| **AUDIT-NEW-05** | **MEDIUM** *(P2)* | CWE-208 / Account Enumeration Timing | [auth.service.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/auth/auth.service.ts#L670-L709) | `requestPasswordReset()` returns immediately for unknown users while active users incur DB writes + synchronous SMTP latency. **Fix:** Queue outbound reset emails asynchronously (or decouple from request latency). |
| **AUDIT-NEW-06** | **MEDIUM** *(P2)* | CWE-319 / Cleartext SMTP Transmission | [mailer.service.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/notifications/mailer.service.ts#L75-L121) | `transmitSimpleSmtp()` uses unencrypted `node:net` TCP with zero `STARTTLS`/TLS, zero SMTP `AUTH`, ignores `SMTP_SECURE`/`USER`/`PASS`, and advances `step++` blindly per `data` chunk. **Fix:** Use TLS/STARTTLS + AUTH-capable SMTP implementation (rejecting cleartext in production unless explicitly permitted). |
| **AUDIT-NEW-11** | **MEDIUM** *(P2)* | Container Attack Surface | [apps/api/Dockerfile](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/Dockerfile#L23), [apps/web/Dockerfile](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/web/Dockerfile#L24) | Production `runner` stages copy full `node_modules` including devDependencies (`typescript`, `vitest`, `eslint`). **Fix:** Use production-only `npm ci --omit=dev` stage or pruned standalone build. |
| **AUDIT-NEW-12** | **MEDIUM** *(P2)* | CI/CD Supply-Chain Hygiene | [.github/workflows/ci.yml](file:///d:/antigravity/upgrade%20convoy%20fleet/.github/workflows/ci.yml) | No top-level least-privilege `permissions:` block (`contents: read`); mutable `@v4` action tags instead of pinned commit SHAs; non-blocking `npm audit`; no Trivy container scan or Docker build validation. |
| **AUDIT-NEW-14** | **LOW** *(P3)* | CWE-942 / Config & CWE-532 / Log Hygiene | [security.config.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/common/config/security.config.ts), [prisma.service.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/prisma/prisma.service.ts#L149-L150) | `CORS_ORIGIN` not required in staging/prod (defaults to `http://localhost:3000`); `PrismaService.onModuleInit()` logs raw `error.message` without `sanitizeConnectionErrorMessage()`. |
| **AUDIT-NEW-15** | **LOW** *(P3)* | CWE-598 / Query-String Credential | [llm-provider.interface.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/ai/llm-provider.interface.ts#L63), [ai-assistant.service.ts](file:///d:/antigravity/upgrade%20convoy%20fleet/apps/api/src/ai/ai-assistant.service.ts#L135-L143) | Gemini REST request embeds `apiKey` in `?key=` query string (prefer `x-goog-api-key` header) and skips quota recording on tool-less LLM calls. |
| **M-05** | **HIGH** *(P0 Release Gate)* | Supply Chain / Container / Pentest | `package-lock.json`, CI | Trivy container scan and external OWASP API Top-10 penetration test not yet executed; 3 high production advisories remain (Section 3). |
| **F-05** | **CRITICAL** *(P0 Release Gate)* | Malware Upload Protection | `virus-scanner.interface.ts` | Fail-closed quarantine works (`403`), **but live ClamAV daemon is not deployed**. Do not claim antivirus protection until live EICAR detection passes. |

---

## 3. Live Production Dependency Vulnerability Audit (`task-5646`, `2026-12-17`)

Command: `npm.cmd audit --omit=dev --json` (executed against live npm registry outside sandbox, `956` prod / `505` dev / `186` optional / `1,552` total dependencies).

- **Summary:** **`critical: 0` | `high: 3` | `moderate: 32` | `low: 0` | `info: 0` (`35` total)**

| Package | Severity | Vulnerable Range | Advisories (GHSA) | `effects` / Fix Available |
|---|---|---|---|---|
| `image-size` | **high** | `0.6.3 - 2.0.2` | `GHSA-5p2g-fcmc-qvqq` (JXL/HEIF DoS loop), `GHSA-w3rx-r6r6-pgpr` (ICNS DoS loop) | No direct `effects` listed (`fixAvailable: true` — transitive build/Expo; verify lockfile resolution before bumping). |
| `postcss` | **high** | `<=8.5.22` | `GHSA-qx2v-qp2m-jg93` (CSS stringify XSS), `GHSA-6g55-p6wh-862q`, `GHSA-fxqj-rqcc-2cmp`, `GHSA-r28c-9q8g-f849` (sourceMappingURL `.map` read/traversal) | Affects `@expo/metro-config`, `next`; fix requires major upgrade **`next@16.5.3` (`isSemVerMajor: true`)**. |
| `tar` | **high** | `<=8.0.1` | 22 high advisories incl. `GHSA-mhqm-9wj8-w7r4`, `GHSA-jmj2-9c5q-vw73`, `GHSA-hqgx-p3r3-2cfg`, `GHSA-gvrf-jx37-rjv5`, `GHSA-6wwr-g865-f46r`, `GHSA-4pf9-5fpx-xmr6`, `GHSA-3wwj-8j6r-q339`, `GHSA-98v3-7xjr-fg83`, `GHSA-wpwg-r92p-fjjh`, `GHSA-rgjp-p5j7-w36x`, `GHSA-qv2w-fc3h-pm27`, `GHSA-p96f-8xj2-g85p`, `GHSA-mpg7-vg3p-wc3m`, `GHSA-ffhw-4r4q-5cwv`, `GHSA-7c32-79xj-j3jp`, `GHSA-72fp-85cc-g945`, `GHSA-xm6h-2993-3ch9`, `GHSA-9hmx-4f52-v64x`, `GHSA-9239-v992-p74f`, `GHSA-5qxq-cgm8-6j7r`, `GHSA-343g-5v7x-x325`, `GHSA-25mm-r35j-6hgm` (symlink escapes, PAX forgery, OOM DoS) | No direct `effects` listed (`fixAvailable: true` — build/CLI/Expo chain; verify resolution carefully without `--force` breakage). |
| *32 packages* | moderate | Various | `@expo/*`, `glob`, `minimatch`, `uuid` (`GHSA-w5hq-g745-h8pq`), `xcode`, `test-exclude`, `@jest/transform`, `@react-native/*`, etc. | Expo `58.1.4` / React Native `0.89.1` major upgrade window. |

*(Zero changes were made to `package.json` or `package-lock.json` during this read-only audit.)*

---

## 4. Residual External Security Risks

1. Cloud KMS key rotation & envelope encryption for DB dumps (`backup-postgres.sh` produces unencrypted custom dumps).
2. Edge WAF / DDoS protection in front of API and WebSocket ingress.
3. Live ClamAV scanning (`F-05`) and external OWASP API Top-10 penetration test (`M-05`).
4. Secure `CORS_ORIGIN`, `TRUST_PROXY`, `THROTTLE_AUTH_FAIL_POLICY=closed`, and `METRICS_SCRAPE_TOKEN` enforcement in staging/production deployment manifests.
