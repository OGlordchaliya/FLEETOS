# FleetOS — Project Status Tracker

**Last Updated:** 2026-12-05  
**Current Phase:** Phase B Implementation & Unit/HTTP Verification Complete — **Awaiting Live PostgreSQL Execution for Phase B Acceptance Gate** (Phase C Blocked Until Gate Passes)

---

## 1. Phase B Acceptance Gate Evaluation (Per Part 18)

| Acceptance Criterion | Status | Evidence / Blocker |
|---|---|---|
| System-auth security design is defensible | **IMPLEMENTED BUT NOT RUNTIME-VERIFIED** | Replaced spoofable `app.system_auth_context` GUC bypass with 9 narrow `SECURITY DEFINER` functions (`SET search_path = pg_catalog, public`) owned by `NOLOGIN` role `fleetos_auth_definer` in `migration 0004`; zero `fleetos_auth_definer` table grants on 20 fleet/telemetry tables. Awaits live Postgres run. |
| Unnecessary system-auth access removed | **COMPLETE AND TESTED** | Deleted `PrismaService.runInSystemAuthTransaction`; refactored `AuthService.register`, `confirmEmailVerification`, `confirmPasswordReset` onto standard transactions/tenant RLS. Zero remaining callers in `apps/api/src`. |
| Tenant RLS policies verified | **IMPLEMENTED BUT NOT RUNTIME-VERIFIED** | All 25 tenant tables (`subscriptions`..`audit_logs` + `webhook_receipts`) enforce `FORCE ROW LEVEL SECURITY` + `fn_current_tenant_id()`. Live SQL verification in `tenant-rls.integration.spec.ts` skipped locally (no Postgres/Docker). |
| Cross-tenant access attempts denied | **PARTIALLY VERIFIED (App PASS / SQL BLOCKED)** | `TenantContextGuard` unit tests pass (`5/5`); PostgreSQL SQL RLS cross-tenant `SELECT/INSERT/UPDATE/DELETE` tests written in `tenant-rls.integration.spec.ts` awaiting Postgres. |
| Missing/invalid tenant context fails closed | **IMPLEMENTED BUT NOT RUNTIME-VERIFIED** | `PrismaService.runInTenantTransaction` rejects invalid UUIDs before SQL (`prisma-rls-context.spec.ts`); SQL `fn_current_tenant_id()` evaluates empty/malformed GUCs to `NULL` (tested in `tenant-rls.integration.spec.ts`, awaiting Postgres). |
| Connection-pool tenant leakage tested | **IMPLEMENTED BUT NOT RUNTIME-VERIFIED** | `connection_limit=1` pool GUC reset test implemented in `tenant-rls.integration.spec.ts`, awaiting Postgres. |
| Real non-superuser DB role used in tests | **IMPLEMENTED BUT NOT RUNTIME-VERIFIED** | `fleetos_app` (`NOSUPERUSER NOBYPASSRLS`) dynamically provisioned in `provision-db-roles.sh` + CI for `test:rls`, awaiting Postgres. |
| Hardcoded DB passwords removed from migrations | **COMPLETE AND TESTED** | Zero password literals in migrations `0001`–`0005`, `ci.yml`, `.env.example`, or `tenant-rls.integration.spec.ts`. |
| GPS raw-body capture works | **COMPLETE AND TESTED** | `main.ts` (`rawBody: true`, `256kb` parser on `/api/v1/gps/webhooks`) + `GpsController` verified over real Nest/Express HTTP requests (`webhook-security.spec.ts`). |
| HMAC verification uses original request bytes | **COMPLETE AND TESTED** | Whitespace alterations, modified bytes, and key reordering under existing signature all rejected (`401`); non-canonical raw JSON signed over original bytes accepted (`200`). |
| Replay protection implemented & tested | **COMPLETE AND TESTED** *(Service/HTTP; DB Write Awaits Postgres)* | Timestamp window (`±300s`/`+60s`), `webhook_receipts` (`P2002` duplicate rejection), `GPS_WEBHOOK_REPLAY_DETECTED` audit, malformed/oversized rejection tested in `webhook-security.spec.ts`. |
| TypeScript, builds & unit/security tests pass | **COMPLETE AND TESTED** | `typecheck`, `lint`, `prisma:validate`, `nest build`, `next build` (22/22 routes), `map-core`, `shared-types`, and `vitest run` (`17` files / `52` tests PASS, `6` DB tests skipped) exited `0` on `2026-12-05`. |
| Documentation matches implementation | **COMPLETE AND TESTED** | All 8 root `.md` audit/status reports updated directly from observed files and tool results. |

---

## 2. External Dependencies Blocking Runtime Verification

1. **Docker Desktop / PostgreSQL 16 + PostGIS 3.4 / Redis 7:** Not installed on this Windows host. Live execution of `prisma migrate deploy`, `provision-db-roles`, `prisma:seed`, and `npm run test:rls` requires running GitHub Actions CI (`ci.yml`) or providing a reachable `DATABASE_URL` / `FLEETOS_APP_DB_PASSWORD`.
2. **MinIO / S3, SMTP, LLM API Key, Real GPS Vendor Credentials:** Required before runtime verification of Phases F, H, K, and commercial OEM hardware integrations.

---

## 3. Next Required Action Before Phase C
- Execute PostgreSQL `prisma migrate deploy`, `infra/scripts/provision-db-roles.sh`, and `npm run test:rls --workspace @fleetos/api` against real PostgreSQL 16 (`postgis/postgis:16-3.4`) to close the runtime PostgreSQL gate before beginning **Phase C (MapLibre GL JS & PostGIS Spatial Infrastructure)**.
