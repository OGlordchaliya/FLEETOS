# FleetOS — Project Status Tracker

**Last Updated:** 2026-12-15  
**Current Phase Status:**
- **Phase C:** Implementation/verification complete; explicit owner acceptance remains separately recorded as pending.
- **Phase D Stage 1:** Accepted according to its recorded acceptance evidence (`af2710a` / Run `48356403898`, `789f877` / Run `48624932344`, `8e88d4b` / Run `48626124414`); post-acceptance audit corrections (`D1-AUDIT-01` & `D1-AUDIT-02`) verified end-to-end in GitHub Actions Run `48818130371` (`236258c`, `18/18` live integration specs passed, `0` skipped).
- **Phase D Stage 2:** Planning only; not authorized for implementation (`D-04`, `D-05`, `D-06` `BLOCKED`; pre-OEM frontend onboarding issue `D-08` locally verified & awaiting live CI/owner acceptance).
- **Phase E–M:** **NOT STARTED**.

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
- **Phase D Non-Regression & Owner-Acceptance Note:** Phase D Stage 1 was separately authorized on top of the verified Phase C codebase without an explicit Project Owner acceptance signature on Phase C acceptance docs; accordingly, Phase C retains its awaiting-approval status record rather than inventing prior approval. Re-running `FLEETOS_SMOKE_LOCAL_TILES=true npm.cmd run smoke:maplibre` (`64/64` PNG tiles `200`, `centerMovedDelta: 0.001952`, `0` errors) and CI Run `48624932344` Step `13` (`success`) confirmed zero Phase C regressions.
- **Not Verified / Pending:**
  - Local PostgreSQL/PostGIS/RLS execution (`10` skipped DB specs locally).
  - Unauthenticated GitHub `/actions/runs/{id}/logs` REST endpoint (`HTTP 403`; live integration test counts resolved via Step 14 `::notice::` workflow annotations on `/check-runs/{id}/annotations`).
  - Explicit Project Owner signature closing the Phase C acceptance checklist (`Phases D Stage 2+` and `E–M` unstarted).

---

## 3. Phase D — Stage 1 Infrastructure Foundation, Remediation & Audit Corrections (`D-01`, `D-02`, `D-03`, `D-07`, `ST1-01`–`ST1-06`, `D1-AUDIT-01`–`D1-AUDIT-02`)

- **Baseline Stage 1 Accepted Evidence (`544c264` Run `48241060281`, `af2710a` Run `48356403898`, `789f877` Run `48624932344`, `8e88d4b` Run `48626124414`, `completed / success`):**
  - `ioredis@^5.11.1`, `bullmq@^5.81.6`, `@socket.io/redis-adapter@^8.3.0`, queue config/URI redaction, `sanitizeConnectionErrorMessage()`, and `HealthService.getReadiness()` bounded Redis probing (`D-01`, `ST1-04`).
  - Migration `20261209000001_phase_d_stage1_telemetry_infra` adding canonical `fuel_level_pct` / `sensors_json` / `ingest_protocol` fields, tenant-scoped `telemetry_dead_letters` (`FORCE RLS` expanding RLS coverage to `26` tables), and `fn_gps_list_active_organization_ids` (`fleetos_auth_definer` / `fleetos_auth` only).
  - Stage 1 Remediation Closure (`af2710a`, `ST1-01`–`ST1-06`): `createMany({ skipDuplicates: true })` (`ON CONFLICT DO NOTHING` preventing `SQLSTATE 25P02` aborts), tenant-vs-super-admin `GET /api/v1/gps/queues/status` isolation across all roles (`ST1-02`), `ParseEnumPipe` + atomic `PENDING -> REQUEUED` row-lock claim & outage rollback in `replayDeadLetter()` (`ST1-03`), graceful async DLQ drain in `TelemetryIngestWorker.onModuleDestroy()` + `RedisIoAdapter` bounded retry/fallback/recovery (`ST1-04`), caller-transaction `AlertsService.createOrDeduplicate(..., tx)` preventing stranded offline devices (`ST1-05`), and zero-mock PG+PostGIS+Redis E2E suite `telemetry-pipeline-e2e.integration.spec.ts` (`ST1-06`).
  - Baseline Live CI Execution (`48624932344` on `789f877` & `48626124414` on `8e88d4b`, `postgis/postgis:16-3.4` + `redis:7-alpine`, Step `14` `success`): Public `/check-runs/{id}/annotations` verified **`total=17 passed=17 failed=0 skipped=0 todo=0`** across `postgis-spatial.integration.spec.ts` (`3/3`), `queue-redis.integration.spec.ts` (`2/2`), `telemetry-pipeline-e2e.integration.spec.ts` (`4/4`), and `tenant-rls.integration.spec.ts` (`8/8`).
- **Post-Acceptance Audit Corrections (`D1-AUDIT-01` & `D1-AUDIT-02`, CI-Verified on `236258c` / Run `48818130371`):**
  - `D1-AUDIT-01` Worker Readiness Monitoring: Imported `QueuesModule` into `HealthModule`, added `WorkerHealthTracker` (`apps/api/src/queues/worker-health.ts`) wired into `TelemetryIngestWorker` and `MaintenanceSweeperWorker`, and exposed `workers` (`status`, `enabled`, `deploymentMode: 'inline' | 'combined' | 'api_only'`, `telemetryIngest`, `maintenanceSweeper`) cleanly inside `HealthService.getReadiness()` so `/health/ready` returns `HTTP 503` if enabled workers are missing, still initializing, or unavailable (`apps/api/test/health.service.spec.ts` `6/6`, `queues-and-sweepers.spec.ts` `10/10`, plus live Redis lifecycle test #3 added to `queue-redis.integration.spec.ts`, expanding live CI integration coverage from `17` to `18` specs).
  - `D1-AUDIT-02` Project Status Reconciliation: Reconciled current-phase labels across `PROJECT_STATUS.md`, `MASTER_ISSUE_REGISTER.md`, and `DEVELOPMENT_ROADMAP.md`, and published [PHASE_D_STAGE1_AUDIT_CORRECTIONS.md](./PHASE_D_STAGE1_AUDIT_CORRECTIONS.md) and [PHASE_D_STAGE1_FINAL_STATUS.md](./PHASE_D_STAGE1_FINAL_STATUS.md).
  - **Latest Local Windows Execution (`npm.cmd test`, `0` failed):** `25 passed | 4 skipped (29)` files — **`96 passed | 18 skipped (114)` tests** (`18` DB/Redis specs skipped locally without Docker/Postgres/Redis — NEVER reported as passed); `prisma validate`, `typecheck` (`5/5`), `lint` (`0` errors/warnings), and `build` (`22/22` Next routes) all passed.
  - **Latest Live CI Execution (`48818130371` on `236258c`, `postgis/postgis:16-3.4` + `redis:7-alpine`, `completed / success`):** All `18` workflow steps (`1–14` & `26–29`, including Step `13` Ubuntu Chrome MapLibre WebGL smoke test and Step `14` restricted-role PG+Redis gate) passed. Public `/check-runs/150099302752/annotations` verified **`total=18 passed=18 failed=0 skipped=0 todo=0`** across `postgis-spatial.integration.spec.ts` (`3/3`), `queue-redis.integration.spec.ts` (`3/3`, including `D1-AUDIT-01` real BullMQ worker lifecycle transitions), `telemetry-pipeline-e2e.integration.spec.ts` (`4/4`), and `tenant-rls.integration.spec.ts` (`8/8`).
- **Stage 2+ Boundary & `D-08` Onboarding Resolution (`D-04`, `D-05`, `D-06` `BLOCKED`; `D-08` Local Unit/Component/Guard/Build Verified, Live CI & Owner Acceptance Pending):**
  - Commercial OEM & hardware integrations (`D-04`–`D-06`) and TCP/UDP/MQTT/HTTP_POLL ingestion remain **NOT STARTED / BLOCKED** pending verified hardware/API documentation and explicit Stage 2 authorization.
  - **`D-08` (Provider-Driven GPS Integration Onboarding UI):** Resolved via metadata-driven provider schemas in `packages/shared-types/src/telemetry.ts` (`validateProviderCredentialValues()`), adapter descriptors (`GpsProviderAdapter` / `GpsAdapterRegistry`), `GpsService` / `GpsController` (`GET /gps/providers`, `GET/POST /gps/integrations`, `POST /gps/integrations/:id/verify`, `PATCH /gps/integrations/:id/credentials`), `apps/web/src/lib/gps-onboarding.ts` (exact submitted payloads: `SIMULATOR` -> `{ mode: 'dev_simulator' }`, `GENERIC_WEBHOOK` -> `{ webhookSecret }`, `THIRD_PARTY_WEBHOOK` -> `{ webhookSecret }`), and refactored `apps/web/src/app/integrations/page.tsx`.
  - **Master Remediation Operation (`2026-12-15`, Uncommitted Pending Owner Approval & Push):** Also fixed `SEC-REM-01` (sanitized 5xx/query logs in `AllExceptionsFilter`), `SEC-REM-02` (`OrganizationsService` RLS wrapping & removed `tx.role.create`), `SEC-REM-03` (prod wildcard `CORS_ORIGIN` guard in `main.ts`), `API-REM-01` (`ParseUUIDPipe` + 366-day clamp in `reports`), `DB-REM-01` (tenant-scoped `entityId` validation in `DocumentsService`), `WEB-REM-01` (CSV refresh retry, error parsing, inclusive UTC end-date in `reports/page.tsx`), and `INFRA-REM-01` (`127.0.0.1:` loopback bindings in `docker-compose.yml`). Also reconciled `SECURITY.md`, `API_DOCUMENTATION.md`, and `DEPLOYMENT_GUIDE.md`.
  - **Latest Local Windows Execution (`2026-12-15`, `task-4710`, `0` failed):** `shared-types` build PASS, `prisma validate` PASS (placeholder `DATABASE_URL`), `typecheck` (`5/5`) PASS, `lint` (`0` errors/warnings) PASS, `build` (`22/22` Next routes) PASS, `npm.cmd test`: `29 passed | 4 skipped (33)` files — **`114 passed | 18 skipped (132)` tests** (`@fleetos/api` `85/103`, `@fleetos/web` `26/26` incl. `IntegrationsPage.spec.tsx` `6/6` & `ReportsPage.spec.tsx` `2/2`, `@fleetos/map-core` `3/3`; `18` live DB/Redis tests skipped locally without Docker/Postgres/Redis). Live CI execution awaits commit & push; explicit Project Owner acceptance remains separate. See [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md).

---

## 4. External Dependencies & Host Constraints

- **Local Windows Host Limits:** `docker`, `psql`, `redis-server`, MinIO/S3, and SMTP are absent on the workstation, so PostgreSQL 16 + PostGIS 3.4 integration execution relies on GitHub Actions CI (`postgis/postgis:16-3.4`).
- **Future Phases:** Commercial OEM GPS vendor specs/credentials, Redis/BullMQ runtime, S3/MinIO object store, SMTP credentials, and `AI_API_KEY` remain Phase D–M dependencies tracked in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md).
