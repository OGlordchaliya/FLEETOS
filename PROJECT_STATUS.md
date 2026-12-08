# FleetOS — Project Status Tracker

**Last Updated:** 2026-12-08  
**Current Phase:** Phase C Technical Remediation Complete (`C-01` – `C-21`, CI Run `48111215184`) — **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**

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

## 2. Phase C Acceptance Criteria Status (`C-01` – `C-21`) — **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`** (`48111215184`)

- **Implemented & Locally Tested (`4e62a4c`):**
  - **MapLibre GL JS, Worker Sync, Clustering, Popups, Playback & 18-Check Browser Smoke (`C-01`–`C-03`, `C-08`, `C-10`, `C-17`):** `@fleetos/map-core` (`3/3` Vitest), `@fleetos/web` (`14/14` Vitest), `npm run build` (`22/22` Next routes with `sync:maplibre-worker`), `npm run typecheck` (`5/5`), `npm run lint` (`0` errors/warnings), and `npm run smoke:maplibre` (`external-osm` `63/63` HTTP `200`, `centerMovedDelta: 0.00193`; `fixture-local-png` `72/72` HTTP `200`, `centerMovedDelta: 0.001975`; `0` uncaught or non-tile console errors).
  - **Hard-Bounded Telemetry Retention (`C-19`) & Strict WebSocket Organization Validation (`C-20`):** `TelemetryRetentionStore` (`MAX_CACHED_TELEMETRY_ENTRIES = 500`, `MAX_HIGH_WATER_TIMESTAMP_ENTRIES = 2000`) enforces hard upper bounds across >500 and >2,000 active vehicles with deterministic 2-tier LRU eviction, monotonic `retiredFloorMs` watermark, and `currentVehicles` snapshot preservation; `reconcileRealtimeTelemetryUpdate` & `LiveTrackingPage` enforce `isValidOrganizationId` (rejecting missing, `null`, empty, cross-tenant, and invalid-format payloads before state/cache mutation). Verified in `telemetry-state.spec.ts` (`7/7`), `LiveTrackingViewportLifecycle.spec.tsx` (`4/4`), and `@fleetos/api` `telemetry-gateway.spec.ts` (`2/2`).
- **CI-Verified (`48111215184`, commit `4e62a4c536cb00359a40f85f9e02165796228842`):**
  - GitHub Actions Run `#14` (Job `147636440546`, `completed / success`, Steps `1`–`14` & `26`–`29`) verified migrations & PostGIS triggers (`C-04`–`C-07`, `C-11`, `C-12`), `npm run typecheck`, `npm run lint`, `npm run build`, `npm test`, Step `13` (`FLEETOS_SMOKE_LOCAL_TILES=true npm run smoke:maplibre` on Ubuntu Chrome WebGL), and Step `14` (`npm run test:rls` across all 10 live DB integration tests on `postgis/postgis:16-3.4`). Prior runs `47760108660`, `47761210055`, `47834134287`, `47885274664`, `48096585128`, `48105265051` all concluded `success`.
- **Documentation Reconciliation (`C-18`, `C-21`):** Status, roadmap, completion report, register (`C-01`–`C-21`), testing reports, and [PHASE_C_FINAL_REMEDIATION_REPORT.md](./PHASE_C_FINAL_REMEDIATION_REPORT.md) reconciled on `2026-12-08`.
- **Locally Unexecuted / Independently Unverified:**
  - Local execution of PostgreSQL/PostGIS RLS integration specs (`tenant-rls.integration.spec.ts` `7` tests, `postgis-spatial.integration.spec.ts` `3` tests) is **NOT VERIFIED locally** (`SKIP` due to missing `docker`/`psql` on Windows host — verified only in CI `postgis/postgis:16-3.4`).
  - Unauthenticated GitHub `/actions/runs/{id}/logs` returns `HTTP 403`; CI verification uses `/actions/runs/{id}/jobs` step outcomes + local test logs.
  - Project Owner independent review of `C-19`/`C-20`/`C-21` and explicit approval remain pending before Phase D starts.

---

## 3. External Dependencies & Host Constraints

- **Local Windows Host Limits:** `docker`, `psql`, `redis-server`, MinIO/S3, and SMTP are absent on the workstation, so PostgreSQL 16 + PostGIS 3.4 integration execution relies on GitHub Actions CI (`postgis/postgis:16-3.4`).
- **Future Phases:** Commercial OEM GPS vendor specs/credentials, Redis/BullMQ runtime, S3/MinIO object store, SMTP credentials, and `AI_API_KEY` remain Phase D–M dependencies tracked in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md).
