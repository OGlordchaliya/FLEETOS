# FleetOS — Phase D CI/CD Evidence Report

**Report Date:** 2026-12-30  
**Repository:** `https://github.com/OGlordchaliya/FLEETOS.git` (`main`)  
**Authoritative Code Commit:** `6856cdd5c37126241369b1486f0305d2ba77be79`  
**Authoritative CI Execution:** **GitHub Actions Run `#67`** (`id: 52786348560`, `2026-12-30T15:58:44Z`–`16:18:38Z`) *(also documented in [CI_CD_EVIDENCE_RECONCILIATION_REPORT.md](./CI_CD_EVIDENCE_RECONCILIATION_REPORT.md))*

> **Public REST API Evidence Note:** Unauthenticated requests to `/actions/runs/{id}/logs` return `HTTP 403`. Every job conclusion, individual workflow step conclusion, test/restore/Trivy/audit annotation, and artifact byte size reported here was directly retrieved from GitHub REST API `/actions/runs/52786348560`, `/jobs`, `/check-runs/{jobId}/annotations`, and `/artifacts`.

---

## 1. Run `#67` (`52786348560`) Job-by-Job & Annotation Results

| # | Job Name | Job ID | Conclusion | Verified Step Results & Official GitHub Annotations |
|---:|---|---:|---|---|
| 1 | `App Verify, Unit Tests, MapLibre Smoke, Live Integration & M-01 Restore` (`app-verify`) | `163387980756` | **`completed / success`** | Steps `1`–`15` ALL **`success`**: PostgreSQL 16 + PostGIS 3.4 migrations & seed, TypeScript (`5/5`), ESLint (`0`), production builds (`4/4`), unit/security test suites, Step `13` Chromium MapLibre WebGL smoke test, Step `14` **`Live Integration Suite`: `total=27 passed=27 failed=0 skipped=0 todo=0`** (`distributed-throttle-redis` `3/3`, `object-storage-minio` `2/2`, `phase-e-fleet-ops` `1/1`, `phase-fghi-rls` `1/1`, `phase-g-auth` `1/1`, `phase-i-reports` `1/1`, `postgis-spatial` `3/3`, `queue-redis` `3/3`, `telemetry-pipeline-e2e` `4/4`, `tenant-rls` `8/8`) with `0` errors, Step `15` **`M-01 Restore Drill`: `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`**. |
| 2 | `Independent API Container Build & HTTP Smoke` (`build-api-image`) | `163387981315` | **`completed / success`** | Non-root container (`UID != 0`), zero `/app` secret leaks, live HTTP `/health/live` `200`, `/health/ready` `503` without DB. Uploaded `fleetos-api-image` (`120,779,891` B). |
| 3 | `Independent Web Container Build & HTTP Smoke` (`build-web-image`) | `163387981362` | **`completed / success`** | Non-root container (`UID != 0`), live Next.js HTTP `GET /` `200`. Uploaded `fleetos-web-image` (`190,660,462` B). |
| 4 | `Independent Dependency Security Audit` (`dependency-audit`) | `163387981406` | **`completed / failure`** *(Fail-Closed Policy Block)* | Annotation `Dependency Audit Gate (BLOCKED)`: strictly blocked solely on `@fleetos/mobile` `image-size@1.2.1` (`2` high) and `tar@7.5.24` (`21` high) (`0` crit / `0` high across root non-mobile prod, `@fleetos/api`, `@fleetos/web`, `@fleetos/shared-types`, `@fleetos/map-core`; `node-forge@1.6.0` clean). Uploaded `dependency-audit-reports` (`19,584` B). |
| 5 | `Independent Trivy Scan — API Image` (`trivy-api`) | `163398863903` | **`completed / success`** | Annotation `Trivy Scan (fleetos-api:ci-52786348560)`: **`PASS: critical=0(fixable=0), high=0(fixable=0)`**. Uploaded `trivy-api-reports` (`16,655` B). |
| 6 | `Independent Trivy Scan — Web Image` (`trivy-web`) | `163399010327` | **`completed / success`** | Annotation `Trivy Scan (fleetos-web:ci-52786348560)`: **`PASS: critical=0(fixable=0), high=0(fixable=0)`**. Uploaded `trivy-web-reports` (`12,078` B). |
| 7 | `Mandatory Security & Quality Release Gate` (`release-gate`) | `163400413740` | **`completed / failure`** *(Fail-Closed Gate)* | Annotation `Release Gate BLOCKED`: `Job "dependency-audit" state is "FAIL" (rawOutcome="failure")`; enforces `AUDIT-NEW-31` strictly (`approvedByOwner: false`). Uploaded `release-gate-decision` (`1,878` B). |

---

## 2. Uploaded Run `#67` Artifacts

| Artifact ID | Artifact Name | Exact Size (Bytes) |
|---:|---|---:|
| `18257038072` | `fleetos-api-image` | `120,779,891` |
| `18257740839` | `fleetos-web-image` | `190,660,462` |
| `18256848687` | `trivy-api-reports` | `16,655` |
| `18258160130` | `trivy-web-reports` | `12,078` |
| `18257465458` | `dependency-audit-reports` | `19,584` |
| `18257646802` | `release-gate-decision` | `1,878` |

> **Docs Sync Policy:** Following **Run `#67`**, documentation-only reconciliation changes are pushed with `[skip ci]` so CI `workflow_runs[0]` continues pointing cleanly to executed Run `#67` (`52786348560`).
