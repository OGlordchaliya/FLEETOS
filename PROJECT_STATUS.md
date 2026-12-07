# FleetOS — Project Status Tracker

**Last Updated:** 2026-12-07  
**Current Phase:** Phase C Verified Complete (`47760108660`) — Awaiting User Approval Before Phase D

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

## 2. Phase C Acceptance Criteria Status (`C-01` – `C-13`) — **VERIFIED (`47760108660`)**

- **MapLibre GL JS, Clustering, Popups & Playback UI (`C-01..C-03`, `C-08`, `C-10`):** **VERIFIED** (`@fleetos/map-core` `3/3`, `@fleetos/web` `4/4`, `next build` `22/22` routes, CI `47760108660` Steps 11–12).
- **WebSocket Gateway Auth & Out-of-Order Sync (`C-09`):** **VERIFIED** (`telemetry-gateway.spec.ts`, `telemetry-state.spec.ts`, CI `47760108660` Step 12).
- **PostGIS Migration `0007`, 5 `GiST` Indexes, Spatial Queries & PostGIS Geofencing (`C-04..C-07`, `C-11`, `C-12`, `C-13`):** **VERIFIED IN CI POSTGIS (`47760108660`, commit `92b41a6` Steps 8 & 13 `success`)** against live `postgis/postgis:16-3.4` (`10` live DB specs across `tenant-rls` and `postgis-spatial` on restricted `fleetos_app` & `fleetos_auth`). Local Windows host still lacks PostgreSQL/Docker.

---

## 3. External Dependencies & Host Constraints

- **Local Windows Host Limits:** `docker`, `psql`, `redis-server`, MinIO/S3, and SMTP are absent on the workstation, so PostgreSQL 16 + PostGIS 3.4 integration execution relies on GitHub Actions CI (`postgis/postgis:16-3.4`).
- **Future Phases:** Commercial OEM GPS vendor specs/credentials, Redis/BullMQ runtime, S3/MinIO object store, SMTP credentials, and `AI_API_KEY` remain Phase D–M dependencies tracked in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md).
