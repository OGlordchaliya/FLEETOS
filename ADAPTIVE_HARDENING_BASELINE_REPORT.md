# FleetOS — Adaptive Fleet Hardening: Part A Baseline Audit Report

**Date:** 2026-12-31  
**Repository:** `OGlordchaliya/FLEETOS` (`main`)  
**Audited Commit:** `f0a1a4abbe2b02cc71f1aa573b0c720c7dfc1f57` *(Docs/CI-Run-68 update atop `2dbeb935268b91513257754cd6dbf99fc1ac1bdc`)*  
**Purpose:** Pre-remediation baseline report covering P1–P2 findings, dependency audits, Trivy scan failures, and CI release-gate posture prior to making any code modifications.

---

## 1. Current CI Pipeline State (`Run #68` & `Run #69`)

| Job | Run `#68` (`2dbeb93`) | Run `#69` (`f0a1a4a`) | Observed Details |
|---|---|---|---|
| `app-verify` | **PASS (`success`)** | **PASS (`success`)** | `15/15` steps green; `prisma migrate deploy` (`20261231000001` & `20261231000002`); Chrome WebGL `smoke:maplibre`; live PG/PostGIS/Redis/MinIO **`29/29`** specs; `M-01` (`rls_tables=30 force_rls=30 roles=10`). |
| `build-api-image` | **PASS (`success`)** | **PASS (`success`)** | Non-root `UID!=0`, zero `/app/.env`, live HTTP `/health/live=200` & fail-closed `/health/ready=503`. |
| `build-web-image` | **PASS (`success`)** | **PASS (`success`)** | Non-root `UID!=0`, zero `/app/.env`, live HTTP `200`. |
| `dependency-audit` | **FAIL (`failure`)** | **FAIL (`failure`)** | Blocked on `@fleetos/api` (`ws@8.23.1`), `@fleetos/web` (`ws@8.23.1`), `@fleetos/mobile` (`ws`, `js-yaml`, `tar@7.5.24`, `image-size@1.2.1`), and root (`--omit=dev`). |
| `trivy-api` | **FAIL (`failure`)** | **FAIL (`failure`)** | `Trivy Scan (fleetos-api)`: `FAIL: Detected critical=0 (fixable=0), high=2 (fixable=2)`. |
| `trivy-web` | **FAIL (`failure`)** | **FAIL (`failure`)** | `Trivy Scan (fleetos-web)`: `FAIL: Detected critical=0 (fixable=0), high=2 (fixable=2)`. |
| `release-gate` | **FAIL / BLOCKED** | **FAIL / BLOCKED** | Aggregated upstream `dependency-audit`, `trivy-api`, and `trivy-web` failures cleanly without silent bypass. |
| GitHub Branch Protection | **UNKNOWN (Auth Required)** | **UNKNOWN (Auth Required)** | Unauthenticated `GET /repos/OGlordchaliya/FLEETOS/branches/main/protection` returned `HTTP 401 Unauthorized`; requires owner token/UI check. |

---

## 2. Confirmed P1 & P2 Functional / Concurrency / Scalability Defects

- **`P1-01` (Unified Dispatch Validation):** `TripsService.createTrip()` only rejects `VehicleStatus.ARCHIVED` and ignores `VehicleStatus.MAINTENANCE`, `driver.employmentStatus`, `driver.licenceExpiry`, invalid licence state, and overlapping trip schedules; `assignTrip()` omits licence expiry, schedule overlaps, and `VehicleAssignment` consistency; failed dispatch validations roll back silently without persisted audit records.
- **`P1-02` (Concurrent Trip Assignment Protection):** `model Trip` lacks a `version` optimistic-locking column, and `assignTrip()` performs read-then-write updates without row-level `FOR UPDATE` locking (`vehicles -> drivers -> trips`), optimistic compare-and-swap, or `ConflictException` collision guards for concurrent assignments.
- **`P1-03` (Dependency Remediation — `AUDIT-NEW-31` & `AUDIT-NEW-54`):**
  - Newly disclosed non-breaking patch updates exist for `ws` (`8.23.4`, `7.5.16`, `6.2.9` clearing all 4 `GHSA-rx28`/`w7p6`/`8862`/`25qv` highs) and `js-yaml` (`4.3.3`, `3.15.3` clearing `GHSA-2xrw-5p2q-h55j`) plus `minimatch@11.0.31`/`brace-expansion@5.1.6`/`@isaacs/nonrecursive-glob-match@1.1.14`. Verified via `npm audit fix --dry-run`.
  - Under `@fleetos/mobile`, `tar@7.5.24` (`^7.4.3`, `tar@8.2.3` is major bump) and `image-size@1.2.1` (`^1.0.2`, `image-size@2.4.0` removes CJS default export called by `metro@0.82.5/src/Assets.js:6,33`) remain unfixable without an Expo SDK 58 / RN 0.89 native toolchain upgrade (`J-05`, `AUDIT-NEW-31`), staying `OPEN` and `approvedByOwner: false`.
- **`P2-01` (Operations Inbox Pagination):** `OperationsInboxService.getInbox()` caps each Prisma query at `take: 250` (`vehicle`, `driver`, `gpsDevice`, `trip`), silently dropping operational records above 250 without server-side pagination, filtering, sorting, or accurate totals.
- **`P2-02` (Latest GPS-Device Selection):** `VehiclesService.list()`/`getById()` order `gpsDevices` by `updatedAt DESC` (`take: 5`) and `OperationsInboxService.getInbox()` queries `gpsDevices` unordered (`take: 5`), so non-telemetry edits can misselect an older device over the latest `lastTelemetryAt`.
- **`P2-03` (Dashboard Aggregation Scalability):** `DashboardService.getSummary()` executes full-table `findMany` across `vehicle`, `driver`, `trip`, and `gpsDevice` per request rather than database-side aggregations and targeted indexes.
- **`P2-04` (Dashboard Data-Mode Accuracy & Analytics Separation):** `activeDataMode` only checks `productionVehicles` and `driverRows.length` (missing Trips, GPS devices, Fuel, Maintenance, Alerts), AND `fuelLast30Days` / `maintenanceLast30Days` / `alerts` do not segregate `DataOrigin.DEMONSTRATION` rows from production KPIs in `MIXED` state.

---

## 3. Complete Pre-Remediation `npm audit` Baseline (24 Vulnerabilities: 20 Moderate, 4 High, 0 Critical)

| Package | Installed / Range | Severity | Workspaces / Scope | Upstream Status | Planned Action |
|---|---|---|---|---|---|
| `ws` | `8.23.1`, `7.5.14`, `6.2.7` | **High** (4 advisories) | `api` (prod), `web` (prod), `mobile` (prod/dev) | `8.23.4`, `7.5.16`, `6.2.9` patched in-range | Safe upgrade via `npm audit fix` |
| `js-yaml` | `4.3.2`, `3.15.2` | **High** (`GHSA-2xrw-5p2q-h55j`) | `api` (dev), `web` (dev), `mobile` (prod/dev) | `4.3.3`, `3.15.3` patched in-range | Safe upgrade via `npm audit fix` |
| `tar` | `7.5.24` (`^7.4.3`) | **High** (33 advisories incl. <=8.2.0) | `mobile` (`@expo/cli`) | Patch in `tar@8.2.3` (major under Expo 53) | Retain fail-closed `AUDIT-NEW-31` (`OPEN`) |
| `image-size` | `1.2.1` (`^1.0.2`) | **High** (2 advisories) | `mobile` (`metro@0.82.5`) | `2.x` breaks CJS `getImageSize(content)` | Retain fail-closed `AUDIT-NEW-31` (`OPEN`) |
| `@isaacs/nonrecursive-glob-match` | `1.1.0` | Moderate | Transitive root/dev | Patched in `1.1.14` | Safe upgrade via `npm audit fix` |
| `cron-parser`, `semver`, `bullmq` | `<=5.10.0` / `7.x` | Moderate | `api` (`bullmq@5.81.6` prod) | Requires `bullmq@6.9.11` major bump | Documented (deferred major upgrade) |
| `glob`, `minimatch` | `11.0.10` / `9..15` | Moderate | `api` dev (`@nestjs/cli`), `mobile` | `minimatch` patched; `glob` requires major | `minimatch` & `brace-expansion` patched in-range |
| `expo`, `expo-router`, `uuid`, `xcode`, `@expo/*` | `53.x` / `<11.1.1` | Moderate | `mobile` (`Expo 53`) | Requires `expo@58.1.5` (`J-05` major) | Tracked under `AUDIT-NEW-31` / `J-05` |

---

## 4. Trivy & Release-Gate Baseline Gaps

1. **Missing Repo-Wide Trivy Filesystem Scan (`fs`):** `.github/workflows/ci.yml` runs `trivy image` on API & Web images (`--scanners vuln`) cleanly, but lacks an independent `trivy fs --scanners vuln,misconfig,secret,license` scan across source, lockfiles, Dockerfiles, and `docker-compose.yml`.
2. **Trivy Finding Visibility:** `ci-trivy-parse.mjs` logs aggregate `critical/high` counts without printing specific CVE IDs and affected packages directly into the GitHub Step Summary / error annotation.
3. **Release Gate Terminology:** `ci-release-gate.mjs` uses `PASS | FAIL | BLOCKED` (`gateStatus`) cleanly, and will add explicit `verdict: 'READY' | 'NOT READY' | 'BLOCKED'` + mapping across all 17 checklist gates including `trivy-fs`.
