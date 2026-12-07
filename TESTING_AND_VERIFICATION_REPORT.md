# FleetOS — Testing and Verification Report

**Report Date:** 2026-12-07

## 1. Local Host Checks (`d:\antigravity\upgrade convoy fleet`)

| Check / Suite | Exact Command | Exit Code | Status | Scope / Limitations |
|---|---|---|---|---|
| TypeScript Typecheck | `npm.cmd run typecheck` | `0` | **PASS** | All 5 workspaces (`@fleetos/api`, `@fleetos/mobile`, `@fleetos/web`, `@fleetos/map-core`, `@fleetos/shared-types`). |
| ESLint | `npm.cmd run lint` | `0` | **PASS** | `@fleetos/api` & `@fleetos/web` (`0` warnings/errors). |
| Prisma Schema Validation | `npm.cmd run prisma:validate --workspace @fleetos/api` | `0` | **PASS** | Validated PostGIS `Unsupported("geometry(...)")` + core schema cleanly. |
| Production Builds | `npm.cmd run build` | `0` | **PASS** | `nest build`, `next build` (`22/22` routes with `maplibre-gl`), `map-core`, `shared-types`. |
| Monorepo Vitest Suite (`task-1610`) | `npm.cmd test` | `0` | **PASS (`23 passed \| 2 skipped`, `65 passed \| 10 skipped`)** | `@fleetos/api`: `19 passed \| 2 skipped` (`58 passed \| 10 skipped`); `@fleetos/web`: `3 passed` (`4 passed`, `maplibre-gl` canvas mocked in jsdom); `@fleetos/map-core`: `1 passed` (`3 passed`). Live DB specs (`tenant-rls` 7 + `postgis-spatial` 3) skip locally (`RUN_DB_INTEGRATION_TESTS` unset). |

## 2. GitHub Actions CI Verification History (`postgis/postgis:16-3.4`)

| Run ID | Commit SHA | Timestamp (UTC) | Result | Notes & Verified Scope |
|---|---|---|---|---|
| `47531384409` | `a416d13d040d608f620ca1af057195b774cfbde9` | 2026-12-05T14:35:23Z–14:37:40Z | **`success`** | Pre-expansion baseline RLS + `seed.ts` ESM fix (Steps 1–12). |
| `47532646302` | `6cf0d972fe84933b16ee7628e03ba720370a3450` | 2026-12-05T14:49:04Z–14:50:53Z | **`success`** | Expanded 25-table `tenant-rls.integration.spec.ts` + migrations `0001`–`0005` (Steps 1–12). |
| `47613325811` | `9b3b8fc9fce04cda9e6be8ccc1727566f9490e9e` | 2026-12-06T05:29:37Z | `failure` | Workflow YAML heredoc indentation error before job dispatch (`0` check runs); fixed in `4f9e9bc`. |
| `47751458291` | `4f9e9bc98f4de42a31b71c12a2ca4e798c7bba5d` | 2026-12-07T04:45:11Z–04:47:23Z | **`success`** | **Phase B Final Verification:** All Steps 1–13 & 24–27 passed (`migration 0006`, dual-role `fleetos_app` vs `fleetos_auth`, ephemeral CI secrets, atomic `webhook_receipts` + 25-table RLS suite). |
| `47760108660` | `92b41a6ca583cb40bc654e9402af6f491796961d` | 2026-12-07T05:57:43Z–05:59:55Z | **`success`** | **Phase C Verification:** All Steps `1`–`13` & `24`–`27` passed (`migration 20261207000001_postgis_spatial_infrastructure`, all 5 `GiST` indexes, `npm test` across `api`/`web`/`map-core`, and `test:rls` executing both `tenant-rls` and `postgis-spatial` against live `postgis/postgis:16-3.4`). |

- **Raw Log Access Constraint:** Unauthenticated GitHub REST `/actions/runs/{id}/logs` returns `HTTP 403 Must have admin rights to Repository.` and `artifacts_count` is `0`, so CI evidence uses step conclusions via `/actions/runs/{id}/jobs` combined with direct local Vitest stdout execution.

## 3. Remaining Unverified Categories (Phases D–M)

- Redis/BullMQ queue workers, commercial OEM GPS vendor connectors, S3/MinIO object storage uploads, SMTP/Mailpit dispatch, AI LLM tool-calling, Playwright Chromium E2E, load benchmarks, and PostgreSQL backup restore execution.
