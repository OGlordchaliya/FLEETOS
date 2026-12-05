# FleetOS — Testing and Verification Report

**Report Date:** 2026-12-05

## 1. Local Host Checks (`d:\antigravity\upgrade convoy fleet`)

| Check / Suite | Exact Command | Exit Code | Status | Scope / Limitations |
|---|---|---|---|---|
| TypeScript Typecheck | `npm.cmd run typecheck` | `0` | **PASS** | All 5 workspaces (`api`, `mobile`, `web`, `map-core`, `shared-types`). |
| ESLint | `npm.cmd run lint` | `0` | **PASS** | `@fleetos/api` & `@fleetos/web` (zero warnings/errors). |
| Prisma Schema Validation | `$env:DATABASE_URL='postgresql://fleetos:placeholder@localhost:5432/fleetos?schema=public'; npm.cmd run prisma:validate --workspace @fleetos/api` | `0` | **PASS** | Validated schema syntax cleanly. |
| Production Builds | `npm.cmd run build` | `0` | **PASS** | `nest build`, `next build` (22/22 routes), `@fleetos/map-core`, `@fleetos/shared-types`. |
| Seed Script Runtime Check | `npm.cmd run prisma:seed --workspace @fleetos/api` | `1` *(Expected no local DB)* | **VERIFIED ESM/TS LOAD** | Previously failed with `ReferenceError: require is not defined`; now loads cleanly and reaches `prisma.permission.upsert()` (fails locally only at TCP `localhost:5432` because PostgreSQL is not installed on host). |
| Unit, Security & HTTP Webhook Tests | `npm.cmd test` | `0` | **PASS (52/52 executed; 6 skipped)** | 17 Vitest files passed (includes real Express/Nest HTTP raw-body capture, whitespace/key-order HMAC, replay rejection, `256kb` limit, `SECURITY DEFINER` wrapper guards, staging/prod secret config checks, and mocked services). `tenant-rls.integration.spec.ts` skipped locally (`RUN_DB_INTEGRATION_TESTS` unset). |

## 2. GitHub Actions CI Verification (`postgis/postgis:16-3.4`)

- **Baseline CI Fix Run (`47531384409`, commit `a416d13`):** **COMPLETED / `success`** across all 12 workflow steps (`build`, `prisma:validate`, `prisma:generate`, `prisma:migrate:deploy`, `prisma:seed`, `typecheck`, `lint`, `test`, `provision-db-roles.sh`, and `test:rls` against `fleetos_app` on live `postgis/postgis:16-3.4`).
- **Note on Raw Log Access:** Unauthenticated GitHub REST API `/logs` download returns `403 Must have admin rights to Repository`; step status/conclusions are retrieved from `/actions/runs/{id}/jobs`.
- **Expanded 25-Table `tenant-rls.integration.spec.ts` Run:** Being verified on push in the latest GitHub Actions workflow run.

## 3. Unverified Categories (Phases C–M)

- PostGIS spatial queries, Redis/BullMQ queue workers, S3/MinIO uploads, Playwright E2E, mobile EAS/emulator builds, load testing, and backup restore execution.
