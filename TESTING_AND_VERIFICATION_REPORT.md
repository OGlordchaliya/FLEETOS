# FleetOS — Testing and Verification Report

**Report Date:** 2026-12-17

## 1. Local Host Checks (`d:\antigravity\upgrade convoy fleet`)

| Check / Suite | Exact Command | Exit Code | Status | Scope / Limitations |
|---|---|---|---|---|
| TypeScript Typecheck | `npm.cmd run typecheck` | `0` | **PASS** | All 5 workspaces (`@fleetos/api`, `@fleetos/mobile`, `@fleetos/web`, `@fleetos/map-core`, `@fleetos/shared-types`). |
| ESLint | `npm.cmd run lint` | `0` | **PASS** | `@fleetos/api` & `@fleetos/web` (`0` warnings/errors). |
| Prisma Schema Validation & Generate (`task-5075`) | `prisma validate` & `prisma generate` | `0` | **PASS** | Validated PostGIS `Unsupported("geometry(...)")`, Phase F/G/H/I, and `NotificationPreference` schema cleanly (placeholder `DATABASE_URL`). |
| Production Builds | `npm.cmd run build` | `0` | **PASS** | `nest build`, `next build` (`15.5.31`, `prebuild` -> `sync:maplibre-worker`, `25/25` routes incl. `/admin`, `/reset-password`, `/verify-email`), `map-core`, `shared-types`. |
| Monorepo Vitest Suite (`task-5781` + `task-5799`) | `npm.cmd test` | `0` | **PASS (`40 passed \| 10 skipped`, `160 passed \| 27 skipped`)** | `@fleetos/api`: `31 passed \| 10 skipped` (`125 passed \| 27 skipped`, incl. `backend-remediation.spec.ts` `9/9`); `@fleetos/web`: `8 passed` (`32 passed`); `@fleetos/map-core`: `1 passed` (`3 passed`). All `27` live DB/Redis/MinIO specs skip locally and run in CI. |
| Reproducible Browser MapLibre Smoke (`task-5459`) | `FLEETOS_SMOKE_LOCAL_TILES=true npm.cmd run smoke:maplibre` | `0` | **PASS (Edge WebGL 2.0 + CI Chrome)** | Local Edge WebGL 2.0 (`85/85` PNG tiles HTTP `200`, `centerMovedDelta: 0.00198`, resize `630 -> 755`, `/alerts` unmount cleanup, `0` uncaught/non-tile errors) + CI Run `49883347111` Step `13` (`success`). |

## 2. GitHub Actions CI Verification History (`postgis/postgis:16-3.4`)

| Run ID | Commit SHA | Timestamp (UTC) | Result | Notes & Verified Scope |
|---|---|---|---|---|
| `47531384409` | `a416d13d040d608f620ca1af057195b774cfbde9` | 2026-12-05T14:35:23Z–14:37:40Z | **`success`** | Pre-expansion baseline RLS + `seed.ts` ESM fix (Steps 1–12). |
| `47532646302` | `6cf0d972fe84933b16ee7628e03ba720370a3450` | 2026-12-05T14:49:04Z–14:50:53Z | **`success`** | Expanded 25-table `tenant-rls.integration.spec.ts` + migrations `0001`–`0005` (Steps 1–12). |
| `47613325811` | `9b3b8fc9fce04cda9e6be8ccc1727566f9490e9e` | 2026-12-06T05:29:37Z | `failure` | Workflow YAML heredoc indentation error before job dispatch (`0` check runs); fixed in `4f9e9bc`. |
| `47751458291` | `4f9e9bc98f4de42a31b71c12a2ca4e798c7bba5d` | 2026-12-07T04:45:11Z–04:47:23Z | **`success`** | **Phase B Final Verification:** All Steps 1–13 & 24–27 passed (`migration 0006`, dual-role `fleetos_app` vs `fleetos_auth`, ephemeral CI secrets, atomic `webhook_receipts` + 25-table RLS suite). |
| `47760108660` | `92b41a6ca583cb40bc654e9402af6f491796961d` | 2026-12-07T05:57:43Z–05:59:55Z | **`success`** | **Phase C Baseline Verification:** All Steps `1`–`13` & `24`–`27` passed (`migration 20261207000001_postgis_spatial_infrastructure`, 5 `GiST` indexes, `npm test`, and `test:rls` on `postgis/postgis:16-3.4`). |
| `47761210055` | `d01cb3d8aa8a25cc062a7c0206c0479d14fb63fb` | 2026-12-07T06:06:14Z–06:08:23Z | **`success`** | Phase C docs/status sync run across Steps `1`–`13` & `24`–`27`. |
| `47834134287` | `4d6c3ffc1db86c4fa5411d2ad6d767064a01eb14` | 2026-12-07T13:45:58Z–13:48:34Z | **`success`** | Phase C `C-14`/`C-15` + Next.js MapLibre worker fix verified across Steps `1`–`13` & `24`–`27`. |
| `47885274664` | `4d74f36c23581c1c11a718e7b0f68aaa1822aef5` | 2026-12-07T17:59:19Z–18:01:49Z | **`success`** | Phase C Remediation Baseline (`C-14`–`C-17`): Steps `1`–`14` & `26`–`29` passed (`smoke:maplibre` + live PostGIS `test:rls`). |
| `48096585128` | `5448c6a5139afaa16947cec9213d01367f394087` | 2026-12-08T15:41:10Z–15:43:53Z | **`success`** | Phase C Settlement Baseline (`C-14`–`C-19`): Steps `1`–`14` & `26`–`29` passed (`smoke:maplibre` + live PostGIS `test:rls`). |
| `48105265051` | `bf0f28e84b0fd7a850cb23593b298eeb906fbd14` | 2026-12-08T16:23:13Z–16:26:17Z | **`success`** | Docs & remediation report sync (`5448c6a..bf0f28e`), Job `147615167926` `completed / success`. |
| `48111215184` | `4e62a4c536cb00359a40f85f9e02165796228842` | 2026-12-08T16:51:54Z–16:54:36Z | **`success`** | Phase C Narrow Correction Baseline (`C-19`–`C-21`): Steps `1`–`14` & `26`–`29` passed. |
| `48114259825` | `f65ccc92279761a46a430792a5238114081507e4` | 2026-12-08T17:06:42Z–17:09:05Z | **`success`** | Docs & remediation report sync (`4e62a4c..f65ccc9`), Steps `1`–`14` & `26`–`29` `success`. |
| `48120131310` | `9745f29308ad2f2b880def53a301b68b91db8105` | 2026-12-08T17:35:35Z–17:38:27Z | **`success`** | Phase C Remediation Baseline (`C-19`–`C-21`): Steps `1`–`14` & `26`–`29` passed on `ubuntu-latest` + `postgis/postgis:16-3.4`. |
| `48122182743` | `852449de0b3b993d39339919465ea15fe6144edf` | 2026-12-08 | **`success`** | Docs reconciliation sync (`9745f29..852449d`) across Steps `1`–`14` & `26`–`29`. |
| `48230297702` | `69bc6477494c83840732917c2dbc6a44d795cdad` | 2026-12-09T04:40:54Z–04:43:31Z | **`success`** | **Phase C Final Code/Test Verification (`C-19`–`C-21`):** All 18 Steps (`1`–`14` & `26`–`29`, Job `148052152986`) passed on `ubuntu-latest` + `postgis/postgis:16-3.4`, verifying pure-LRU telemetry cache hard caps (`500`/`2,000`), removal of global cross-vehicle `retiredFloorMs` watermark, O(1) `exitRevision`/`organizationEpoch` pre-exit snapshot resurrection protection, strict WS `organizationId` & playback isolation, Step `13` (`smoke:maplibre`), and Step `14` (`test:rls` across all 10 live PostGIS specs). |
| `48231635852` | `75ba447afc3e5ebb31ec91612aac4d108e29149d` | 2026-12-09T04:51:41Z–04:54:16Z | **`success`** | **Phase C Docs Reconciliation Verification (`C-21`):** All 18 Steps (`1`–`14` & `26`–`29`, Job `148056654965`) passed on `ubuntu-latest` + `postgis/postgis:16-3.4` against `75ba447`. |
| `48235066648` | `aa27287e4989a49a41482870e772481f97091d26` | 2026-12-09T05:18:57Z | **`success`** | **Phase C Owner Acceptance Prep Commit:** Verified all 18 steps against final Phase C audit docs prior to Phase D approval. |
| `48241060281` | `544c264edc08c9233f1f7856cbce7bc945a251ed` | 2026-12-09T06:06:07Z–06:09:06Z | **`success`** | **Phase D Stage 1 Infrastructure Verification (`D-01`–`D-03`, `D-07`):** All 18 Steps (`1`–`14` & `26`–`29`, Job `148087952708`) passed on `ubuntu-latest` + `postgis/postgis:16-3.4` + `redis:7-alpine`. |
| `48356403898` | `af2710a` | 2026-12-11 | **`success`** | Phase D Stage 1 Remediation (`ST1-01`–`ST1-06`) live PG/PostGIS/Redis verification. |
| `48624932344` | `789f877` | 2026-12-11 | **`success`** | Emitted live integration counts (`17 passed / 0 failed / 0 skipped`) via `::notice::` annotations. |
| `48626124414` | `8e88d4b` | 2026-12-11 | **`success`** | Stage 1 final verification & acceptance docs sync (`17/17` live specs). |
| `48818130371` | `236258c` | 2026-12-11 | **`success`** | `D1-AUDIT-01` worker readiness probes (`18 passed / 0 failed / 0 skipped`). |
| `48819150116` | `d5eba27` | 2026-12-11 | **`success`** | Audit closure docs sync (`18/18` live specs). |
| `49600185830` | `8c7e52bebf22bd33387576793f315063c970e3d3` | 2026-12-15T17:19:19Z | **`success`** | **`D-08` + Master Remediation (`SEC-REM-01`–`03`, `API-REM-01`, `DB-REM-01`, `WEB-REM-01`, `INFRA-REM-01`):** All 18 steps `success`; `/check-runs/152741025996/annotations`: `total=18 passed=18 failed=0 skipped=0 todo=0` (`postgis-spatial` 3, `queue-redis` 3, `telemetry-pipeline-e2e` 4, `tenant-rls` 8). |
| `49872183149` | `293f742fb198d0498f8d95a15d7d38e19e3d01ba` | 2026-12-16T18:30Z | `failure` *(Step `16` `M-01` only)* | **Steps `1`–`15` `success`:** `migrations` (`20261215000001` & `20261216000001`), `typecheck`, `lint`, `build`, unit suites, Chrome MapLibre smoke, Step `15` (`npm audit` advisory warning), **and Step `14` `total=24 passed=24 failed=0 skipped=0 todo=0`**. |
| `49873546125` | `98c9126da2673ef1b40b9db022b34a5ddcf01447` | 2026-12-16T18:37Z | `failure` *(Step `16` `M-01` only)* | Steps `1`–`15` `success` (`24/24` live specs); Step `16` exited `1` after `?schema=public` fix. |
| `49874688686` | `f06e9cfe47cbd3fccf5740b8cf03c65262b76bfe` | 2026-12-16T18:42Z | `success` *(compound `set -e` caveat)* | `24/24` live specs passed; Step `16` `{ ... } \|\| ...` masked intermediate errors — tightened in `87661ae` / `8e2c73e`. |
| `49881647317` | `87661aeb382e523294c254ff9fced069feb6c70f` | 2026-12-16T19:15Z | `failure` *(transient Step `13`)* | Steps `1`–`12` `success`; Step `13` failed silently — passed locally (`85/85` tiles, `task-5459`) and passed in Run `49883347111` after adding diagnostics. |
| `49883347111` | `8e2c73eeef3c99e3d9b658730169100017b5fd5d` | 2026-12-16T19:24Z | **`success`** | **Master Cross-Phase CI (`20/20` steps green):** Step `13` Chrome MapLibre smoke `success`, **Step `14` `total=27 passed=27 failed=0 skipped=0 todo=0`** (`distributed-throttle-redis` 3, `object-storage-minio` 2 incl. `F-01`, `phase-e-fleet-ops` 1, `phase-fghi-rls` 1, `phase-g-auth` 1, `phase-i-reports` 1, `postgis-spatial` 3, `queue-redis` 3, `telemetry-pipeline-e2e` 4, `tenant-rls` 8), Step `15` non-root + advisory warning (`M-05`), **and Step `16` strict `set -euo pipefail` `M-01` restore drill `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`.** |

- **Raw Log Access Constraint:** Unauthenticated GitHub REST `/actions/runs/{id}/logs` returns `HTTP 403 Must have admin rights to Repository.` and `artifacts_count` is `0`, so CI evidence uses step conclusions via `/actions/runs/{id}/jobs` combined with direct local Vitest stdout execution.

## 3. Remaining Unverified Categories (Phase D Stage 2+ & Phases E–M)

- Commercial OEM GPS vendor connectors (`D-04` Samsara, `D-05` Geotab) & physical hardware parsers (`D-06`, pending device specs), live ClamAV daemon (`F-05`), live TLS/AUTH SMTP relay (`K-01`), live AI LLM provider key (`H-01`), payment gateway webhooks (`K-04`), Playwright Chromium E2E (`L-01`), load/scale/WS benchmarks (`L-02`–`L-04`, `I-05`), `axe-core` audit (`L-05`), Trivy + external pentest + 3 remaining high advisories (`M-05`), and staging rollout drill (`M-06`). *(Note: S3/MinIO `F-01`/`M-03` and isolated PostgreSQL backup/restore `M-01` ARE CI-verified in Run `49883347111`.)*
