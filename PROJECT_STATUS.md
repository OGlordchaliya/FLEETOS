# FleetOS — Project Status Tracker

**Last Updated:** 2026-12-07  
**Current Phase:** Phase C Verified Complete (`C-01` – `C-18`, CI Run `47885274664`) — Awaiting User Approval Before Phase D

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

## 2. Phase C Acceptance Criteria Status (`C-01` – `C-18`) — **VERIFIED (`47885274664`)**

- **MapLibre GL JS, Worker Fix, Clustering, Popups, Playback & Browser Smoke (`C-01..C-03`, `C-08`, `C-10`, `C-17`):** **VERIFIED** (`@fleetos/map-core` `3/3`, `@fleetos/web` `4/4` files / `10/10` tests, `next build` `22/22` routes with `sync:maplibre-worker`, `npm run smoke:maplibre` passing against live OSM `54/54` + `--local-tiles` `57/57`, and CI Run `47885274664` Steps `11`–`13`).
- **WebSocket Gateway Auth, Viewport Stability, Membership Sync & Pure Updaters (`C-09`, `C-14`, `C-15`, `C-16`):** **VERIFIED** (`telemetry-gateway.spec.ts` `2/2`, `telemetry-state.spec.ts` `4/4`, `LiveTrackingViewportLifecycle.spec.tsx` `3/3` including `<React.StrictMode>`, and CI Run `47885274664` Step `12`).
- **PostGIS Migration `0007`, 5 `GiST` Indexes, Spatial Queries & PostGIS Geofencing (`C-04..C-07`, `C-11`, `C-12`, `C-13`):** **VERIFIED IN CI POSTGIS (`47885274664`, `4d74f36` Steps `8` & `14` `success`, extending `47760108660`, `47761210055`, `47834134287`)** against live `postgis/postgis:16-3.4` (`10` live DB specs across `tenant-rls` and `postgis-spatial` on restricted `fleetos_app` & `fleetos_auth`). Local Windows host lacks PostgreSQL/Docker.
- **Documentation Reconciliation (`C-18`):** **VERIFIED** across register, status, acceptance, testing, design, and roadmap files.

---

## 3. External Dependencies & Host Constraints

- **Local Windows Host Limits:** `docker`, `psql`, `redis-server`, MinIO/S3, and SMTP are absent on the workstation, so PostgreSQL 16 + PostGIS 3.4 integration execution relies on GitHub Actions CI (`postgis/postgis:16-3.4`).
- **Future Phases:** Commercial OEM GPS vendor specs/credentials, Redis/BullMQ runtime, S3/MinIO object store, SMTP credentials, and `AI_API_KEY` remain Phase D–M dependencies tracked in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md).
