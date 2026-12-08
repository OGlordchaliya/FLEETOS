# FleetOS — Project Status Tracker

**Last Updated:** 2026-12-07  
**Current Phase:** Phase C Technical Remediation Complete (`C-01` – `C-19`, CI Run `48096585128`) — **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**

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

## 2. Phase C Acceptance Criteria Status (`C-01` – `C-19`) — **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`** (`48096585128`)

- **MapLibre GL JS, Worker Fix, Clustering, Popups, Playback & 18-Check Browser Smoke (`C-01..C-03`, `C-08`, `C-10`, `C-17`):** **VERIFIED** (`@fleetos/map-core` `3/3`, `@fleetos/web` `4/4` files / `12/12` tests, `next build` `22/22` routes with `sync:maplibre-worker`, `npm run smoke:maplibre` passing external OSM `57/57` + pan/zoom/resize/`/alerts` cleanup and fixture PNG `65/65` + 17 desktop / 4 mobile route presentation audit, plus CI Run `48096585128` Steps `11`–`13`). See [docs/MAPLIBRE_BROWSER_TESTING.md](./docs/MAPLIBRE_BROWSER_TESTING.md).
- **WebSocket Gateway Auth, Viewport Stability, Membership Sync, Pure Updaters & Bounded Cache (`C-09`, `C-14`, `C-15`, `C-16`, `C-19`):** **VERIFIED** (`telemetry-gateway.spec.ts` `2/2`, `telemetry-state.spec.ts` `5/5`, `LiveTrackingViewportLifecycle.spec.tsx` `4/4` including `<React.StrictMode>` & 1,000-event flood, bounded `TelemetryRetentionStore` `500`/`2000` limits with `retiredFloorMs` watermark, and CI Run `48096585128` Step `12`).
- **PostGIS Migration `0007`, 5 `GiST` Indexes, Spatial Queries & PostGIS Geofencing (`C-04..C-07`, `C-11`, `C-12`, `C-13`):** **VERIFIED IN CI POSTGIS (`48096585128`, `5448c6a` Steps `8` & `14` `success`, extending `47760108660`, `47761210055`, `47834134287`, `47885274664`)** against live `postgis/postgis:16-3.4` (`10` live DB specs across `tenant-rls` and `postgis-spatial` on restricted `fleetos_app` & `fleetos_auth`). Local Windows host lacks PostgreSQL/Docker.
- **Documentation Reconciliation (`C-18`):** **DOCUMENTATION RECONCILED** across register, status, acceptance, testing, design, roadmap files, and [PHASE_C_FINAL_REMEDIATION_REPORT.md](./PHASE_C_FINAL_REMEDIATION_REPORT.md) (**`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**).

---

## 3. External Dependencies & Host Constraints

- **Local Windows Host Limits:** `docker`, `psql`, `redis-server`, MinIO/S3, and SMTP are absent on the workstation, so PostgreSQL 16 + PostGIS 3.4 integration execution relies on GitHub Actions CI (`postgis/postgis:16-3.4`).
- **Future Phases:** Commercial OEM GPS vendor specs/credentials, Redis/BullMQ runtime, S3/MinIO object store, SMTP credentials, and `AI_API_KEY` remain Phase D–M dependencies tracked in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md).
