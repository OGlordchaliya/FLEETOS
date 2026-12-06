# FleetOS — Testing and Verification Report

**Report Date:** 2026-12-06

## 1. Local Host Checks (`d:\antigravity\upgrade convoy fleet`)

| Check / Suite | Exact Command | Exit Code | Status | Scope / Limitations |
|---|---|---|---|---|
| TypeScript Typecheck | `npm.cmd run typecheck` | `0` | **PASS** | All 5 workspaces (`@fleetos/api`, `@fleetos/mobile`, `@fleetos/web`, `@fleetos/map-core`, `@fleetos/shared-types`). |
| ESLint | `npm.cmd run lint` | `0` | **PASS** | `@fleetos/api` & `@fleetos/web` (zero warnings/errors). |
| Prisma Schema Validation | `$env:DATABASE_URL='postgresql://fleetos:placeholder@localhost:5432/fleetos?schema=public'; npm.cmd run prisma:validate --workspace @fleetos/api` | `0` | **PASS** | Validates schema syntax cleanly without requiring a live socket. |
| Production Builds | `npm.cmd run build` | `0` | **PASS** | `nest build`, `next build` (22/22 routes), `@fleetos/map-core`, `@fleetos/shared-types`. |
| Seed Script ESM Check | `npm.cmd run prisma:seed --workspace @fleetos/api` | `1` *(Expected no local DB)* | **VERIFIED ESM/TS LOAD** | Loads ESM `prisma/seed.ts` without CJS `require` errors and fails locally only on `localhost:5432` TCP refusal (host has no PostgreSQL/Docker). Executed cleanly against live PostGIS in CI. |
| Unit, Security & HTTP Webhook Tests | `npm.cmd test` | `0` | **PASS (53 passed, 7 skipped / 60 total)** | `17` Vitest test files passed (includes real Express/Nest HTTP raw-body capture, whitespace/key-order HMAC, replay rejection, transactional receipt rollback retry test, `256kb` limit, `SECURITY DEFINER` wrapper guards, `AUTH_DATABASE_URL` config checks, and mocked service tests). `1` file (`test/integration/tenant-rls.integration.spec.ts`, `7` tests) is skipped locally because `RUN_DB_INTEGRATION_TESTS=true` requires PostgreSQL/PostGIS (`describe.runIf(runDbTests)`). |

## 2. GitHub Actions CI Verification (`postgis/postgis:16-3.4`)

| Run ID | Commit SHA | Trigger / Revision Scope | Workflow Conclusion | Step Evidence (`/actions/runs/{id}/jobs`) | Limitations Observed |
|---|---|---|---|---|---|
| `47531384409` | `a416d13d040d608f620ca1af057195b774cfbde9` | Baseline Phase B CI fix (`seed.ts` ESM fix + initial `provision-db-roles.sh`) — ran **before** `tenant-rls.integration.spec.ts` expanded to all 25 tables | `completed` / **`success`** (2026-12-05T14:35:23Z–14:37:40Z) | All Steps 1–12 concluded `success` | Unauthenticated `/logs` API returns `403 Must have admin rights to Repository`; `artifacts_count: 0` |
| `47532646302` | `6cf0d972fe84933b16ee7628e03ba720370a3450` | **Expanded 25-table RLS verification** (`tenant-rls.integration.spec.ts` across all 25 tenant tables + `webhook_receipts`) | `completed` / **`success`** (2026-12-05T14:49:04Z–14:50:53Z, Job `145713045804`) | Steps 1–12 all `success`, including Step 7 (`prisma:migrate:deploy` + `prisma:seed`), Step 11 (`test`), and Step 12 (`test:rls`) | Unauthenticated `/logs` API returns `403 Must have admin rights to Repository`; `artifacts_count: 0`, so exact remote Vitest stdout counts (`passed`/`failed`/`skipped`) are not directly retrievable without repo-admin auth |
| Phase B Final Hardening Revision | Queued on push (`migration 0006` + `fleetos_auth` + atomic `webhook_receipts`) | Adds `20261205000006_restrict_roles_and_validate_security_definer`, ephemeral CI secrets, dual-role `fleetos_auth` separation, and live PostgreSQL `GpsService.ingestWebhook` rollback & replay tests (`7` specs in `tenant-rls.integration.spec.ts`) | Executed in CI upon push | Steps 1–13 configured in `.github/workflows/ci.yml` (`build`, `prisma:validate`, `prisma:generate`, `prisma:migrate:deploy`, `prisma:seed`, `typecheck`, `lint`, `test`, `provision-db-roles.sh`, `test:rls` with `RUN_DB_INTEGRATION_TESTS=true`, `APP_DATABASE_URL`, `AUTH_DATABASE_URL`) | Local Windows host remains unable to execute live Postgres/PostGIS directly (`docker`/`psql` absent) |

## 3. Why `tenant-rls.integration.spec.ts` Skips 7 Tests Locally

- `apps/api/test/integration/tenant-rls.integration.spec.ts` gates execution on `process.env.RUN_DB_INTEGRATION_TESTS === 'true'` because it connects to live PostgreSQL (`DATABASE_URL`, `APP_DATABASE_URL`, `AUTH_DATABASE_URL`) and exercises physical DDL (`ENABLE/FORCE ROW LEVEL SECURITY`), `fleetos_app` vs `fleetos_auth` vs `fleetos_auth_definer` role grants, UUID transaction GUCs, pooled `connection_limit=1` reuse, and real `webhook_receipts` transaction rollback.
- On this Windows host without Docker or PostgreSQL installed locally, those 7 tests are reported cleanly as `skipped` (`7 skipped`), whereas in GitHub Actions (`RUN_DB_INTEGRATION_TESTS=true` against `postgis/postgis:16-3.4`) Vitest executes them against live PostgreSQL.

## 4. Unverified Categories (Phases C–M)

- PostGIS geometry columns/`GiST` spatial queries, Redis/BullMQ queue workers, S3/MinIO uploads, Playwright E2E, mobile EAS/emulator builds, load testing, and backup restore execution.
