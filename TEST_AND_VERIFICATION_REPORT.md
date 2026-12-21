# FleetOS — Test and Verification Report (Stage 1 Audit)

> **Historical Snapshot Notice (2026-12-21):** Preserved `2026-12-17` read-only Stage 1 audit snapshot. Superseded by [SECURITY_TEST_AND_VERIFICATION_REPORT.md](./SECURITY_TEST_AND_VERIFICATION_REPORT.md) and [CI_CD_EVIDENCE_RECONCILIATION_REPORT.md](./CI_CD_EVIDENCE_RECONCILIATION_REPORT.md).

**Report Date:** 2026-12-17  
**Audited HEAD:** `3ca189ded93fc5fa6d47e097d100edc97829f852` (`main`)

---

## 1. Freshly Executed Local Checks During This Audit (`2026-12-17`)

> All commands below were executed directly in this audit session. Zero source edits were made.

| Check | Exact Command | Task ID | Exit | Result | Scope / Limitations |
|---|---|---|---:|---|---|
| **Prisma Validate** | `DATABASE_URL="postgresql://placeholder:placeholder@127.0.0.1:5432/fleetos?schema=public" npm.cmd run prisma:validate --workspace @fleetos/api` | `task-5619` | `0` | **PASS** | Schema valid against placeholder URL; live DB migration not executed locally. |
| **TypeScript Typecheck** | `npm.cmd run typecheck` | `task-5619` | `0` | **PASS** | All `5/5` workspaces (`@fleetos/api`, `@fleetos/mobile`, `@fleetos/web`, `@fleetos/map-core`, `@fleetos/shared-types`). |
| **ESLint** | `npm.cmd run lint` | `task-5619` | `0` | **PASS** | `@fleetos/api` & `@fleetos/web`: `0` warnings/errors. **Deprecation warning:** `next lint` is deprecated and removed in Next.js 16. |
| **Monorepo Unit & Security Suite** | `npm.cmd test` | `task-5619` | `0` | **PASS (`39 passed \| 10 skipped`, `151 passed \| 27 skipped`, `0` failed)** | Breakdown below. `apps/mobile` and `packages/shared-types` have `0` test suites. |
| **Live Production Dependency Audit** | `npm.cmd audit --omit=dev --json` | `task-5646` | `1` *(advisories present)* | **EXPOSED (`0` critical, `3` high, `32` moderate)** | `image-size` (2 GHSAs), `postcss` (4 GHSAs, `next@16.5.3` major fix), `tar` (22 GHSAs). See [SECURITY_FINDINGS_REPORT.md](./SECURITY_FINDINGS_REPORT.md). |

### Workspace-Level Vitest Breakdown (`task-5619`, `2026-12-17`)

| Workspace | Files | Tests Passed | Tests Skipped | Tests Failed | Duration |
|---|---:|---:|---:|---:|---:|
| `@fleetos/api` | `30 passed \| 10 skipped (40)` | `116` | `27` | `0` | `18.65s` |
| `@fleetos/web` | `8 passed (8)` | `32` | `0` | `0` | `19.51s` |
| `@fleetos/map-core` | `1 passed (1)` | `3` | `0` | `0` | `0.88s` |
| `@fleetos/mobile` | `0` *(no test script)* | `0` | `0` | `0` | — |
| `@fleetos/shared-types` | `0` *(no test script)* | `0` | `0` | `0` | — |
| **TOTAL** | **`39 passed \| 10 skipped (49)`** | **`151`** | **`27`** | **`0`** | — |

### Exactly Which `27` Tests Skipped Locally (NOT Verified Locally — Require PG/PostGIS/Redis/MinIO)
1. `phase-fghi-rls.integration.spec.ts` (`1 skipped`)
2. `phase-e-fleet-ops.integration.spec.ts` (`1 skipped`)
3. `distributed-throttle-redis.integration.spec.ts` (`3 skipped`)
4. `phase-g-auth.integration.spec.ts` (`1 skipped`)
5. `phase-i-reports.integration.spec.ts` (`1 skipped`)
6. `postgis-spatial.integration.spec.ts` (`3 skipped`)
7. `object-storage-minio.integration.spec.ts` (`2 skipped`)
8. `tenant-rls.integration.spec.ts` (`8 skipped`)
9. `telemetry-pipeline-e2e.integration.spec.ts` (`4 skipped`)
10. `queue-redis.integration.spec.ts` (`3 skipped`)

---

## 2. Previously Documented Evidence (NOT Re-Executed in This Audit Turn)

> Distinct from Section 1 so freshly executed results and historical repo records are never conflated.

- **Local Production Build (`next build` / `nest build`):** Previously recorded passing (`25/25` Next.js `15.5.31` routes) in [TESTING_AND_VERIFICATION_REPORT.md](./TESTING_AND_VERIFICATION_REPORT.md) (`2026-12-17`). Not re-run during this read-only audit.
- **Local Edge WebGL Smoke (`FLEETOS_SMOKE_LOCAL_TILES=true npm.cmd run smoke:maplibre`):** Previously recorded passing (`85/85` PNG tiles HTTP `200`, `centerMovedDelta: 0.00198`, resize `630 -> 755`, `/alerts` unmount cleanup) in [TESTING_AND_VERIFICATION_REPORT.md](./TESTING_AND_VERIFICATION_REPORT.md) (`task-5459`). Not re-run during this read-only audit.
- **GitHub Actions CI Run `#39` (`49883347111` on `8e2c73e`, Job `153724593494`):** Documented in [GITHUB_PUSH_REPORT.md](./GITHUB_PUSH_REPORT.md) & [TESTING_AND_VERIFICATION_REPORT.md](./TESTING_AND_VERIFICATION_REPORT.md) as `completed / success` (`20/20` steps), Step `14` `total=27 passed=27 failed=0 skipped=0 todo=0`, and Step `16` strict `M-01` restore drill `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`.
- **GitHub API Limitation:** Unauthenticated `/actions/runs/{id}/logs` returns `HTTP 403`. No external GitHub API request was executed during this audit turn to re-query Run `49884643883` (`3ca189d`).

---

## 3. Critical Test Coverage Gaps Identified

1. **Zero automated concurrency/replay tests** for single-use `auth_tokens` and `organization_invitations` (`AUDIT-NEW-01`).
2. **Zero frontend concurrent `401` refresh mutex tests** — missing test for `/reports` double-refresh (`AUDIT-NEW-02`) and multi-tab `BroadcastChannel` refresh contention.
3. **Zero tests in `apps/mobile`** (`0` test runner) — missed startup `hydrate()` refresh-token rotation drop (`AUDIT-NEW-03`) and volatile `OfflineActionQueue` gaps (`AUDIT-NEW-10`).
4. **Zero `docker build` / `docker compose config` validation in CI** (`AUDIT-NEW-11`, `AUDIT-NEW-12`, `INFRA-REM-01`).
5. **Zero full-stack Playwright E2E tests** (`L-01`), **zero load/scale benchmarks executed** (`L-02`–`L-04`, `I-05`), and **zero `axe-core` accessibility audits** (`L-05`).
6. **Zero live external-service tests** for ClamAV (`F-05`), TLS/AUTH SMTP (`K-01`, `AUDIT-NEW-06`), LLM API (`H-01`), payment webhooks (`K-04`), and OEM/physical GPS trackers (`D-04`–`D-06`).
