# FleetOS — Project Status Tracker

**Last Updated:** 2026-12-09  
**Current Phase:** Phase C (`C-01`–`C-21`, Accepted Baseline) Complete · **Phase D – Stage 1 (`D-01`, `D-02`, `D-03`, `D-07`) Implemented & CI-Verified** (Code Commit `544c264` / CI Run `48241060281`) — **Stage 2+ Awaiting Explicit Owner Approval & Hardware Protocol Specs**

---

## 1. Phase B Acceptance Criteria Status *(Verified Complete on `47751458291`)*

| Acceptance Criterion | Status | Evidence / Notes |
|---|---|---|
| 1. System-auth boundary & SQL validation (`0004`, `0006`) | **VERIFIED** | 9 `SECURITY DEFINER` boundary functions owned by `NOLOGIN` `fleetos_auth_definer`, restricted to `fleetos_auth` via `AUTH_DATABASE_URL`, with SQL UUID/SHA-256/`SIMULATOR` guards; verified in CI Run `47751458291` (`4f9e9bc`). |
| 2. Restricted least-privilege separation (`fleetos_app` vs `fleetos_auth`) | **VERIFIED** | `fleetos_app` has zero `EXECUTE` on auth functions, zero `auth_tokens` access, zero global deletes; verified via negative tests in CI `47751458291`. |
| 3. 25-table tenant isolation (`FORCE RLS`) | **VERIFIED** | Verified across all 25 tables in CI Run `47532646302` (`6cf0d97`) and expanded `47751458291` (`4f9e9bc`), following baseline Run `47531384409` (`a416d13`). |
| 4–6. Real non-superuser role, fail-closed GUCs, pool reset | **VERIFIED** | Executed under `fleetos_app`/`fleetos_auth` (`NOSUPERUSER NOBYPASSRLS`) with `connection_limit=1` tests in CI `47751458291`. |
| 7. Zero hardcoded passwords / static CI secrets | **VERIFIED** | Migrations `0001`–`0007`, `.github/workflows/ci.yml`, and `.env.example` embed zero static DB or test secrets (`openssl rand` + `::add-mask::` per CI run). |
| 8–9. Exact raw-body webhook HMAC & atomic receipt rollback | **VERIFIED** | Verified in `webhook-security.spec.ts` (`5` tests) and live Postgres test #7 in CI `47751458291`. |
| 10–14. CI status reconciliation & docs | **VERIFIED** | Run `47751458291` (`4f9e9bc`), `47532646302` (`6cf0d97`), and `47531384409` (`a416d13`) reconciled; raw `/actions/runs/{id}/logs` `HTTP 403` documented cleanly. |

---

## 2. Phase C Verification & Acceptance Gate (`C-01` – `C-21`)

**Project Status:** **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**

- **Implemented (`C-01` – `C-21`):** MapLibre GL JS map + `sync-maplibre-worker.mjs` + `@fleetos/map-core`, PostGIS `migration 20261207000001_postgis_spatial_infrastructure` (`5` GiST indexes + triggers), tenant-safe spatial endpoints + geofencing, Viewport-decoupled Socket.IO lifecycle (`C-14`–`C-16`), hard-bounded telemetry & timestamp retention (`C-19`), strict WS `organizationId` validation (`C-20`), 18-check browser WebGL verification (`C-17`), and reconciled Phase C documentation (`C-18`, `C-21`).
- **Unit-Tested (`npm.cmd test`, post-final edit `69bc647`, `79 passed | 10 skipped` across `26` files, `0` failed):**
  - `@fleetos/api` (`58 passed | 10 skipped` tests across `21` files), `@fleetos/web` (`18 passed` tests across `4` files), `@fleetos/map-core` (`3 passed` tests in `1` file), plus `typecheck` (`5/5`), `lint` (`0` errors/warnings), `prisma:validate` (with placeholder `DATABASE_URL`), and `build` (`22/22` Next routes).
  - Includes exact `C-19`, `C-20`, and WS gateway tests (`telemetry-state.spec.ts` `9/9`, `LiveTrackingViewportLifecycle.spec.tsx` `6/6`, `telemetry-gateway.spec.ts` `2/2` — detailed test names in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md) and [PHASE_C_TESTING_REPORT.md](./PHASE_C_TESTING_REPORT.md)).
- **Integration-Tested (`10` DB specs):**
  - **Local Host Status:** **10 skipped — NOT VERIFIED locally** (`postgis-spatial.integration.spec.ts` `3 skipped`, `tenant-rls.integration.spec.ts` `7 skipped`; `RUN_DB_INTEGRATION_TESTS` unset because local Windows host lacks Docker/PostgreSQL+PostGIS).
  - **CI PostGIS Container Status (`postgis/postgis:16-3.4`):** **Executed & passed** in GitHub Actions Run `48230297702` (`69bc647`) Step `14` (`npm run test:rls`).
- **Browser-Tested (`npm.cmd run smoke:maplibre`, outside Windows sandbox, Edge WebGL 2.0, worker HTTP `200` `524,030` bytes):**
  - **External Tile Provider Mode (`tileMode: "external-osm"`):** **PASS** (`68/68` OSM tiles HTTP `200`, `tileFailedCount: 0`, `5` sources, `11` layers, popup, `2.85 km` playback, zoom `13.61 -> 15.6`, pan `centerMovedDelta: 0.001952`, resize `630 -> 755`, `/alerts` unmount cleanup, `0` uncaught/non-tile errors, `filteredSocketErrors: 3`).
  - **Deterministic Local Fixture Mode (`tileMode: "fixture-local-png"`):** **PASS** (`67/67` PNG tiles HTTP `200`, `tileFailedCount: 0`, zoom `13.61 -> 15.61`, pan `centerMovedDelta: 0.00193`, resize `630 -> 755`, `/alerts` unmount cleanup, `0` uncaught/non-tile errors, `filteredSocketErrors: 4`).
- **CI-Verified (`48230297702` on `69bc647` & `48231635852` on `75ba447`):**
  - GitHub Actions `FleetOS CI` Run `#18` (`48230297702`, Job `148052152986`, `2026-12-09T04:40:54Z`–`04:43:31Z`, **`completed / success`**) and Run `#19` (`48231635852`, Job `148056654965`, `2026-12-09T04:51:41Z`–`04:54:16Z`, **`completed / success`**) both passed all 18 Steps (`1`–`14` & `26`–`29`), including Step `8` migrations/seed, Step `12` unit suite, Step `13` (`FLEETOS_SMOKE_LOCAL_TILES=true npm run smoke:maplibre` on Ubuntu Chrome WebGL), and Step `14` (`test:rls` on `postgis/postgis:16-3.4`). Prior Phase C runs `47760108660`–`48122182743` all concluded `success`. See [PHASE_C_FINAL_AUDIT.md](./PHASE_C_FINAL_AUDIT.md), [PHASE_C_FINAL_ISSUE_REGISTER.md](./PHASE_C_FINAL_ISSUE_REGISTER.md), and [PHASE_C_OWNER_ACCEPTANCE_REPORT.md](./PHASE_C_OWNER_ACCEPTANCE_REPORT.md).
- **Not Verified / Pending:**
  - Local PostgreSQL/PostGIS/RLS execution (`10` skipped specs locally).
  - Unauthenticated GitHub `/actions/runs/{id}/logs` REST endpoint (`HTTP 403`; job step status verified via `/jobs`).
  - Independent Project Owner review & explicit acceptance before Phase D (`Phases D–M` unstarted).

---

## 3. Phase D — Stage 1 Infrastructure Foundation (`D-01`, `D-02`, `D-03`, `D-07`)

- **Implemented & Unit/CI-Verified (`544c264`, CI Run `48241060281`, `completed / success`):**
  - `ioredis@^5.11.1`, `bullmq@^5.81.6`, `@socket.io/redis-adapter@^8.3.0`, queue config/URI redaction, and `HealthService.getReadiness()` Redis reporting (`D-01`).
  - Migration `20261209000001_phase_d_stage1_telemetry_infra` adding canonical `fuel_level_pct` / `sensors_json` / `ingest_protocol` fields, tenant-scoped `telemetry_dead_letters` (`FORCE RLS` expanding RLS coverage to `26` tables), and `fn_gps_list_active_organization_ids` (`fleetos_auth_definer` / `fleetos_auth` only).
  - Modular `GpsProviderAdapter` capabilities, `TelemetryQueueService`, `TelemetryIngestWorker` (UUID bounds, concurrent `P2002` idempotency, pre-commit `webhook_receipts` rollback safety, DLQ + tenant replay endpoints `D-02`), `MaintenanceSweeperWorker` (`D-03` offline device alerts, `D-07` expired receipt purge), and `RedisIoAdapter` WS scaling.
  - Local checks (`87 passed | 13 skipped` Vitest across `28` files; `13` DB/Redis integration tests skipped locally without Docker/Postgres/Redis; Edge `smoke:maplibre` `72/72` PNG tiles `PASS`) + live CI Run `48241060281` against `postgis/postgis:16-3.4` + `redis:7-alpine` (`RUN_DB_INTEGRATION_TESTS=true` & `RUN_REDIS_INTEGRATION_TESTS=true`).
- **Blocked / Deferred to Stage 2+ (`D-04`, `D-05`, `D-06`):** Physical GPS hardware protocol docs and commercial OEM sandbox credentials are absent; zero mock OEM parsers added, and Stage 2+ awaits explicit Project Owner authorization. See [PHASE_D_STAGE1_REPORT.md](./PHASE_D_STAGE1_REPORT.md).

---

## 4. External Dependencies & Host Constraints

- **Local Windows Host Limits:** `docker`, `psql`, `redis-server`, MinIO/S3, and SMTP are absent on the workstation, so PostgreSQL 16 + PostGIS 3.4 integration execution relies on GitHub Actions CI (`postgis/postgis:16-3.4`).
- **Future Phases:** Commercial OEM GPS vendor specs/credentials, Redis/BullMQ runtime, S3/MinIO object store, SMTP credentials, and `AI_API_KEY` remain Phase D–M dependencies tracked in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md).
