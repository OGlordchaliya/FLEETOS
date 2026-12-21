# FleetOS — Complete Credential & Environment Configuration Audit

**Audit Date:** 2026-12-21  
**Scope:** Every `process.env.*` reference in `apps/api/src`, `apps/web/src`, `apps/mobile/src`, `infra/scripts`, `docker-compose.yml`, `.github/workflows/ci.yml`, and `.env.example`.  
**Zero Secret Exposure:** This document contains variable names, classifications, validation behavior, and deployment requirements only — **no real credentials, tokens, passwords, or certificates.**

**Tracked `.env` Check:** `git ls-files` confirmed only **`.env.example`** is tracked in Git. Root **`.dockerignore`** (`2026-12-21`) now blocks `.env`, `.env.*` (except `!.env.example`), `*.pem`, `*.key`, `*.crt`, `*.p12`, `*.pfx`, `*.jks`, `secrets/`, and `backups/` from Docker build contexts.

---

## 1. Classification Key

| Classification | Meaning |
|---|---|
| `MANDATORY` | Required for core staging/production application operation (API fails closed when missing/placeholder). |
| `OPTIONAL` | Defaults safely; not required for core runtime. |
| `FEATURE-GATED` | Required only when the associated feature flag/mode is activated. |
| `FUTURE-PHASE` | Reserved in inventory/docs for unstarted or blocked integrations; must not be activated prematurely. |

---

## 2. Complete Variable Inventory

### A. Core Runtime, Database & Role Separation
| Variable | Classification | Where Used | Validation & Default | Notes / Action |
|---|---|---|---|---|
| `NODE_ENV` | `MANDATORY` | `security.config.ts`, `queue.config.ts`, `main.ts`, `health.service.ts` | Default `development`; `staging`/`production` enable strict checks | Must be `production` in prod pods. |
| `APP_NAME` | `OPTIONAL` | `.env.example` | Unused directly in runtime code (informational) | Keep as doc placeholder; flagged in Section 3. |
| `API_PORT` | `OPTIONAL` | `main.ts` | Default `4000` | Must match container `EXPOSE 4000`. |
| `WEB_PORT` | `OPTIONAL` | `.env.example` | Informational (`next start` uses `PORT`/3000) | Flagged in Section 3. |
| `CORS_ORIGIN` | `MANDATORY` | `security.config.ts`, `main.ts`, `telemetry.gateway.ts` | Staging/prod **fail closed** if missing, `*`, or `CHANGE_ME` | Comma-separated exact HTTPS origins only. |
| `TRUST_PROXY` | `OPTIONAL` | `main.ts` | Unset by default (prevents `X-Forwarded-For` spoofing) | Set hop count (e.g., `1`) strictly behind trusted LB/proxy. |
| `DATABASE_URL` | `MANDATORY` | `prisma.service.ts`, `security.config.ts`, `infra/scripts/*` | Staging/prod **fail closed** if empty/`CHANGE_ME`/`dev_only` | Runtime pods MUST use restricted `fleetos_app` role. |
| `AUTH_DATABASE_URL` | `MANDATORY` | `prisma.service.ts`, `security.config.ts` | Staging/prod **fail closed** if empty, placeholder, or identical to `DATABASE_URL` | Restricted `fleetos_auth` role only. |
| `APP_DATABASE_URL` | `OPTIONAL` *(alias)* | `infra/scripts`, CI integration tests | Same role as runtime `DATABASE_URL` | Documented alias for scripts/integration specs. |
| `MIGRATION_DATABASE_URL` | `FEATURE-GATED` | Migrations / CI / deploy runbooks | Schema-owner role (`CREATE`/`ALTER`) | **NEVER** mount in API runtime containers. |
| `FLEETOS_ADMIN_DATABASE_URL` | `FEATURE-GATED` | CI backup/restore & role provisioning | Admin role; ephemeral in CI | **NEVER** mount in API runtime containers. |
| `FLEETOS_APP_DB_PASSWORD` | `FEATURE-GATED` | `infra/scripts/provision-db-roles.{sh,ps1}` | Enforced >=16 chars & distinct from auth pw | Provisioning time only; masked in CI. |
| `FLEETOS_AUTH_DB_PASSWORD` | `FEATURE-GATED` | `infra/scripts/provision-db-roles.{sh,ps1}` | Enforced >=16 chars & distinct from app pw | Provisioning time only; masked in CI. |
| `SKIP_DB_CONNECT` | `OPTIONAL` | `prisma.service.ts` | Unset by default | Test/build helper only; never `true` in prod. |
| `POSTGRES_PASSWORD` | `FEATURE-GATED` | `docker-compose.yml` | Local fallback `CHANGE_ME_LOCAL_ONLY` | Local dev compose only; `127.0.0.1` bound. |

### B. Authentication, JWT, Encryption & Key Management (`KMS`)
| Variable | Classification | Where Used | Validation & Default | Notes / Action |
|---|---|---|---|---|
| `JWT_ACCESS_SECRET` | `MANDATORY` | `security.config.ts`, `auth.service.ts`, `jwt-auth.guard.ts`, `telemetry.gateway.ts` | Staging/prod require >=32 chars, no placeholder, distinct from refresh | Recommend >=64 random chars; HS256 pinned on verify (`2026-12-21`). |
| `JWT_REFRESH_SECRET` | `MANDATORY` | `security.config.ts` | Staging/prod require >=32 chars, no placeholder, distinct from access | Recommend >=64 random chars. |
| `JWT_ACCESS_TTL` | `OPTIONAL` | `security.config.ts` | Default `15m` | Short-lived access token. |
| `JWT_REFRESH_TTL` | `OPTIONAL` | `security.config.ts` | Default `7d` | Rotated SHA-256 hashed in DB. |
| `COOKIE_SECURE` | `OPTIONAL` | `security.config.ts` | Forced `true` in staging/prod | `HttpOnly`, `Secure`, `SameSite`. |
| `INTEGRATION_ENCRYPTION_KEY` | `MANDATORY` | `security.config.ts`, `encryption.service.ts` | Staging/prod require 32-byte base64 or 64-char hex, no `CHANGE_ME` | AES-256-GCM master key. |
| `KMS_PROVIDER` | `OPTIONAL` *(prod gate)* | `security.config.ts`, `encryption.service.ts` | Default `local_env`; **`aws_kms`/`gcp_kms`/`azure_keyvault` fail closed** | Cloud KMS SDK/account not provisioned (**`BLOCKED`**). |
| `INTEGRATION_ENCRYPTION_KEY_ID` | `FEATURE-GATED` | `security.config.ts`, `encryption.service.ts` | Optional; default `'default'` (`v1:` format). Regex `^[A-Za-z0-9._-]{1,64}$` | Enables versioned `v2:<keyId>:` envelopes for zero-downtime rotation. |
| `INTEGRATION_ENCRYPTION_KEYS_PREVIOUS` | `FEATURE-GATED` | `security.config.ts`, `encryption.service.ts` | Format `keyId:64hexOrBase64,...`; rejects duplicates/bad length | Retired keys for seamless `v1:`/`v2:` decrypt during rotation. |

### C. Redis, Queues, Workers & Distributed Throttling
| Variable | Classification | Where Used | Validation & Default | Notes / Action |
|---|---|---|---|---|
| `REDIS_URL` | `FEATURE-GATED` *(MANDATORY in prod `bullmq`)* | `queue.config.ts`, `redis.service.ts` | Valid `redis://` or `rediss://`; blocks `CHANGE_ME` in staging/prod | Use **`rediss://`** (TLS) in production managed Redis. |
| `QUEUE_DRIVER` | `MANDATORY` | `queue.config.ts` | `inline` \| `bullmq` (default `inline`) | Use `bullmq` with Redis in production. |
| `ENABLE_QUEUE_WORKERS` | `OPTIONAL` | `queue.config.ts`, `health.service.ts` | Default `true` (except `NODE_ENV=test`) | Set `false` on API-only ingress pods; tracked separately in `/health/ready`. |
| `BULLMQ_CONCURRENCY` | `OPTIONAL` | `queue.config.ts` | Clamped `1..32` (default `4`) | Tune per pod CPU/DB pool. |
| `BULLMQ_PREFIX` | `OPTIONAL` | `queue.config.ts` | Unset (BullMQ default) | Added to `.env.example` (`2026-12-21`). |
| `OFFLINE_SWEEPER_CRON` | `OPTIONAL` | `queue.config.ts` | Default `*/2 * * * *` | Repeatable BullMQ cron. |
| `WEBHOOK_RECEIPT_REAPER_CRON` | `OPTIONAL` | `queue.config.ts` | Default `*/15 * * * *` | Repeatable BullMQ cron. |
| `DOCUMENT_EXPIRY_SWEEPER_CRON` | `OPTIONAL` | `queue.config.ts` | Default `0 */6 * * *` | Repeatable BullMQ cron. |
| `REPORT_EXPORT_PURGE_CRON` | `OPTIONAL` | `queue.config.ts` | Default `0 3 * * *` | Repeatable BullMQ cron. |
| `THROTTLE_WINDOW_MS` | `OPTIONAL` | `app.module.ts` | Default `60000` | Global rate-limit window. |
| `THROTTLE_DEFAULT_LIMIT_PER_MIN` | `OPTIONAL` | `app.module.ts` | Default `120` | Unauthenticated / global limit. |
| `THROTTLE_USER_LIMIT_PER_MIN` | `OPTIONAL` | `.env.example` | TenantRateLimitGuard (default 120) | Check alignment in code during Phase M. |
| `THROTTLE_TENANT_LIMIT_PER_MIN` | `OPTIONAL` | `.env.example` | TenantRateLimitGuard (default 600) | Check alignment in code during Phase M. |
| `THROTTLE_AUTH_FAIL_POLICY` | `MANDATORY` *(prod)* | `redis-throttler.storage.ts` | Default `closed` in `production`, `local_fallback` otherwise | Must stay `closed` (503 on Redis outage) in production. |

### D. Object Storage (S3 / MinIO) & Malware Scanning (`ClamAV`)
| Variable | Classification | Where Used | Validation & Default | Notes / Action |
|---|---|---|---|---|
| `S3_ENDPOINT` / `STORAGE_ENDPOINT` | `FEATURE-GATED` | `object-storage.service.ts` | Must be valid `http:`/`https:` | **Alias duplication noted:** `S3_*` wins over `STORAGE_*`. Use HTTPS in prod. |
| `S3_BUCKET` / `STORAGE_BUCKET` | `FEATURE-GATED` | `object-storage.service.ts` | Private bucket (zero anonymous read) | Alias duplication noted. |
| `S3_REGION` / `STORAGE_REGION` | `FEATURE-GATED` | `object-storage.service.ts` | Default `us-east-1` | Alias duplication noted. |
| `S3_ACCESS_KEY_ID` / `STORAGE_ACCESS_KEY` | `FEATURE-GATED` | `object-storage.service.ts`, `docker-compose.yml` | Placeholder only in `.env.example` | Prefer IAM roles/workload identity in cloud prod. |
| `S3_SECRET_ACCESS_KEY` / `STORAGE_SECRET_KEY` | `FEATURE-GATED` | `object-storage.service.ts`, `docker-compose.yml` | Placeholder only in `.env.example` | Ephemeral generated in CI. |
| `S3_FORCE_PATH_STYLE` | `OPTIONAL` | `object-storage.service.ts` | Default `true` (`false` for virtual-hosted AWS S3) | — |
| `S3_TIMEOUT_MS` | `OPTIONAL` | `object-storage.service.ts` | Clamped `500..30000` (default `5000`) | Added to `.env.example` (`2026-12-21`). |
| `AV_SCANNER` | `MANDATORY` *(prod doc uploads)* | `security.config.ts`, `virus-scanner.interface.ts` | Validated `none` \| `clamav` (default `none`) | `none` keeps uploads fail-closed `QUARANTINED` (`403`). Prod requires live `clamav`. |
| `CLAMAV_HOST` | `FEATURE-GATED` | `virus-scanner.interface.ts` | Default `127.0.0.1` | Private VPC/sidecar only (never public). |
| `CLAMAV_PORT` | `FEATURE-GATED` | `virus-scanner.interface.ts` | Integer `1..65535` (default `3310`) | Validated (`2026-12-21`). |
| `CLAMAV_TIMEOUT_MS` | `FEATURE-GATED` | `virus-scanner.interface.ts` | Clamped `500..30000` (default `10000`) | Added & validated (`2026-12-21`). |

### E. GPS Integrations, Hardware TCP & Telemetry
| Variable | Classification | Where Used | Validation & Default | Notes / Action |
|---|---|---|---|---|
| `ENABLE_GPS_SIMULATOR` | `OPTIONAL` | `gps.service.ts` | Disabled in `production` unless `'true'` | Keep **`false`** in production customer environments. |
| `TCP_INGEST_ENABLED` | `FEATURE-GATED` | `tcp-telemetry.service.ts` | Default `false` | Disabled by default; enable only on dedicated private/TLS-fronted TCP pods. |
| `TCP_INGEST_HOST` | `FEATURE-GATED` | `tcp-telemetry.service.ts` | Default `127.0.0.1` | Prod refuses non-loopback bind without `TCP_INGEST_TLS_TERMINATED_EXPLICITLY=true`. |
| `TCP_INGEST_PORT` | `FEATURE-GATED` | `tcp-telemetry.service.ts` | Clamped `0..65535` (default `5027`) | Do not expose raw port publicly. |
| `TCP_INGEST_MAX_CONNECTIONS` | `FEATURE-GATED` | `tcp-telemetry.service.ts` | Clamped `1..1000` (default `100`) | Pair with L4 proxy caps. |
| `TCP_INGEST_TLS_TERMINATED_EXPLICITLY` | `FEATURE-GATED` | `tcp-telemetry.service.ts` | Default `false` | **Acknowledgement ONLY — NOT TLS encryption.** Emits startup warning (`2026-12-21`). |
| `LIVE_TRACKING_MAX_VEHICLES` | `OPTIONAL` | `gps.service.ts` | Default `1000` (clamped <=5000) | Prevents unbounded RAM fetch. |
| *Samsara API Token & Webhook `secretKey`* | `FEATURE-GATED` | Stored **per-tenant encrypted** in DB (`integration_configs`) | AES-256-GCM (`orgId:SAMSARA` AAD) | **Not env vars**; live sandbox `BLOCKED` (`D-04`). |
| *Geotab DB/User/Password/SessionId* | `FEATURE-GATED` | Stored **per-tenant encrypted** in DB (`integration_configs`) | AES-256-GCM (`orgId:GEOTAB` AAD) | **Not env vars**; live sandbox `BLOCKED` (`D-05`). |
| *Generic / Third-Party Webhook Secrets* | `FEATURE-GATED` | Stored **per-tenant encrypted** in DB (`integration_configs`) | AES-256-GCM + SHA-256 hash | **Not env vars**. |

### F. Email, Observability, Reports, Maps, Web/Mobile & AI
| Variable | Classification | Where Used | Validation & Default | Notes / Action |
|---|---|---|---|---|
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_ALLOW_INSECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_TIMEOUT_MS`, `EMAIL_FROM` | `FEATURE-GATED` | `mailer.service.ts` | Prod refuses plaintext SMTP unless `SMTP_ALLOW_INSECURE=true` | Live SMTP relay `BLOCKED` (`K-01`). |
| `LOG_FORMAT` | `OPTIONAL` | `correlation.middleware.ts` | Default `text`; set `json` in prod | Structured JSON logs w/ CRLF stripping. |
| `METRICS_SCRAPE_TOKEN` | `FEATURE-GATED` | `metrics.controller.ts` | >=16 chars required; **`403` disabled when empty** | Constant-time `timingSafeEqual` Bearer check. |
| `REPORT_MAX_ROWS` | `OPTIONAL` | `reports.service.ts` | Default `10000` | Prevents OOM on large exports. |
| `AI_PROVIDER`, `AI_MODEL`, `AI_API_KEY`, `AI_MAX_QUERIES_PER_USER_MONTHLY`, `AI_MAX_QUERIES_PER_ORG_MONTHLY` | `FEATURE-GATED` | `ai-quota.service.ts`, `llm-provider.interface.ts` | Default `none` (`deterministic_tool`); Gemini uses `x-goog-api-key` header | Live LLM key unprovisioned (`H-01`). |
| `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_WS_URL` | `MANDATORY` *(web build)* | `apps/web/src/lib/api-client.ts` | Default localhost | Use HTTPS/WSS in production. |
| `NEXT_PUBLIC_MAP_PROVIDER`, `NEXT_PUBLIC_MAP_STYLE_URL`, `NEXT_PUBLIC_MAP_TILE_URL` | `OPTIONAL` | `FleetMapPanel.tsx` | Default `maplibre_osm` | Public client vars only — never put server secrets in `NEXT_PUBLIC_*`. |
| `NEXT_PUBLIC_MAPBOX_TOKEN`, `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` | `FUTURE-PHASE` | `.env.example` | Empty | Unused in current `maplibre_osm` mode; restrict HTTP referrer if ever enabled. |
| `EXPO_PUBLIC_API_URL`, `EXPO_PUBLIC_WS_URL` | `FEATURE-GATED` *(mobile)* | `apps/mobile/src/lib/mobile-api.ts` | Default localhost | Use HTTPS/WSS in EAS builds. |
| `BACKUP_DIR`, `TARGET_DATABASE_URL`, `CONFIRM_RESTORE`, `ALLOW_UNVERIFIED_RESTORE` | `FEATURE-GATED` | `infra/scripts/{backup,restore}-postgres.sh` | Mandatory `.sha256` unless `ALLOW_UNVERIFIED_RESTORE=true` | Ops scripts only. |
| *Payment Gateway / SMS / WhatsApp / Prod TLS Certs / GitHub Secrets* | `FUTURE-PHASE` | None in repo today | None active | Provision strictly via secret manager / GitHub Environment secrets (`K-04`, `K-01`, TLS ingress). |

---

## 3. Identified Configuration Discrepancies & Recommendations

1. **Duplicate Storage Aliasing:** `S3_*` and `STORAGE_*` both exist (with `S3_*` taking precedence). Standardize deployment manifests on one naming family (`S3_*`).
2. **Unused `.env.example` Documentation Keys:** `APP_NAME`, `WEB_PORT`, and `THROTTLE_USER_LIMIT_PER_MIN` / `THROTTLE_TENANT_LIMIT_PER_MIN` (verify runtime read in `TenantRateLimitGuard` before relying on env override).
3. **Production TLS Requirements:** Configure managed PostgreSQL `sslmode=verify-full`, Redis `rediss://`, S3 `https://`, API/Web/WS TLS ingress, and TLS/mTLS proxy or private APN/VPN for TCP GPS (`TCP_INGEST_TLS_TERMINATED_EXPLICITLY` is only an acknowledgement!).
4. **GitHub Actions Secrets:** Current CI workflow (`FleetOS CI`) requires **zero** static repository secrets — it generates ephemeral per-run credentials via `openssl rand` and masks them with `::add-mask::`. Future staging/production deploy workflows must use protected GitHub Environment secrets with required reviewers.
