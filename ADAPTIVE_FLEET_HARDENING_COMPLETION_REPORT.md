# FleetOS — Adaptive Fleet Hardening Completion Report (Sections A–M)

**Repository:** `OGlordchaliya/FLEETOS` (`main`)  
**Date:** 2026-12-31  
**Baseline Audited:** Commit `f0a1a4abbe2b02cc71f1aa573b0c720c7dfc1f57` (`Run #69` / `Run #68` `52902821907` on `2dbeb93`)  
**Status:** Local Validation Complete (`task-10971`, `task-10985`, `task-10853`) & Live CI Verified in **Run `#70` (`52912294134` on `025efd3ef5db529231f97be36d01767e87cb9761`)**

---

## A. Initial Audit Findings Summary
Recorded verbatim in [ADAPTIVE_HARDENING_BASELINE_REPORT.md](./ADAPTIVE_HARDENING_BASELINE_REPORT.md):
- **`P1-01` Unified Dispatch Validation:** `TripsService.createTrip` ignored vehicle `MAINTENANCE`/`INACTIVE` states, driver `employmentStatus`, `licenceExpiry`, invalid licence strings, and active schedule overlaps; `assignTrip` skipped licence expiry, overlap checks, and active `VehicleAssignment` compatibility; failures left no persistent audit record.
- **`P1-02` Concurrent Trip Assignment:** `Trip` had no `version` column, `assignTrip` lacked row locks (`FOR UPDATE`) and optimistic compare-and-swap protection against simultaneous dispatch races.
- **`P1-03` Dependency Advisories (`AUDIT-NEW-31`, `AUDIT-NEW-54`):** Pre-patch tree had `24` advisories (`4` High incl. `ws@8.23.1` across API/Web/Mobile & `js-yaml` across CLI/dev/Mobile; `20` Moderate; `tar@7.5.24` & `image-size@1.2.1` unfixable non-breakingly under `@fleetos/mobile` Expo 53).
- **`P2-01` Operations Inbox Scalability:** `OperationsInboxService.getInbox` truncated queries at `take: 250` with no pagination metadata, filtering, or server sorting.
- **`P2-02` Deterministic GPS Freshness Selection:** `VehiclesService` ordered `gpsDevices` by `updatedAt DESC` (`take: 5`), allowing non-telemetry updates on older trackers to eclipse newer active devices; `unpairDevice` risked leaving stale `VehicleLocation` snapshots.
- **`P2-03` Dashboard Aggregation Scalability:** `DashboardService.getSummary` fetched full Prisma collections rather than database-side aggregations + composite indexes.
- **`P2-04` Data Mode & Analytics Isolation:** `activeDataMode` inspected only vehicles/drivers rather than all 7 domain tables, and `MIXED` mode needed explicit SQL/Prisma isolation keeping `DEMONSTRATION` fuel, maintenance, and alert figures out of production KPIs.
- **Trivy & Release Gate:** Lacked repo-wide `trivy fs` (`vuln,misconfig,secret,license`), individual CVE/package failure output, and explicit `READY` / `NOT READY` / `BLOCKED` release verdict strings across all 18 mandatory gates.

## B. Implemented P1–P2 Architecture & Code Changes
- **Contracts (`packages/shared-types`):** `TripView.version`, `InboxSortField`, `InboxPaginationMeta`, extended `UnassignedInboxView.pagination`, and `DashboardSummaryView.dataClassification.{dataMode, productionRecordsTotal, productionRecordsByCategory, demonstrationAnalytics}`.
- **Database Migration & Rollback:** [migration.sql](./apps/api/prisma/migrations/20261231000003_adaptive_fleet_hardening/migration.sql) adds `trips.version INTEGER NOT NULL DEFAULT 1` and 6 composite indexes (`trips`, `gps_devices`, `alerts`, `fuel_records`, `maintenance_records`); strictly additive across all 30 `FORCE RLS` tables with [rollback-adaptive-fleet-hardening.sql](./infra/scripts/rollback-adaptive-fleet-hardening.sql).
- **Dispatch & Concurrency (`P1-01`, `P1-02`):** Added [dispatch-eligibility.service.ts](./apps/api/src/trips/dispatch-eligibility.service.ts) (`validate()`, `lockResources()` canonical `vehicles -> drivers -> trips` `FOR UPDATE`), integrated across `createTrip`, `assignTrip`, and `updateStatus` with compare-and-swap (`expectedVersion`, `version: { increment: 1 }`), persisted failed-dispatch audits (`recordFailedDispatchAudit`), and `/trips` `expectedVersion` transmission.
- **Operations Inbox (`P2-01`):** Added [dashboard.dto.ts](./apps/api/src/dashboard/dto/dashboard.dto.ts), wired `InboxQueryDto` on [dashboard.controller.ts](./apps/api/src/dashboard/dashboard.controller.ts) and [operations-inbox.service.ts](./apps/api/src/dashboard/operations-inbox.service.ts) (removing `take: 250`, preserving org-wide `totals`, paginating/filtering/sorting cleanly), and wired `/inbox` UI controls.
- **GPS Freshness (`P2-02`):** Added [gps-selection.helper.ts](./apps/api/src/gps/gps-selection.helper.ts) (`lastTelemetryAt DESC NULLS LAST, updatedAt DESC, id DESC`), updated [vehicles.service.ts](./apps/api/src/vehicles/vehicles.service.ts) and [gps.service.ts](./apps/api/src/gps/gps.service.ts) (promoting fallback device or deleting orphaned `VehicleLocation` on unpair).
- **Dashboard Scalability & Analytics Isolation (`P2-03`, `P2-04`):** Updated [dashboard.service.ts](./apps/api/src/dashboard/dashboard.service.ts) with PostgreSQL `$queryRaw` CTE aggregations, 7-category `productionRecordsByCategory` classification, strict exclusion of `DEMONSTRATION` rows from production `alerts`/`fuelLast30Days`/`maintenanceLast30Days`, separate `demonstrationAnalytics`, and `/` UI `MIXED (Demo Isolated from Prod KPIs)` banner.

## C. Dependency Audit Results (`npm audit`, `ci-dependency-audit.mjs`)
Executed `npm audit fix` cleanly on `package-lock.json` (`task-10846`, 14 package updates, zero `--force`, zero manifest changes) followed by `ci-dependency-audit.mjs` (`task-10853`):
- **`@fleetos/api` (`--omit=dev`):** `0` Critical, **`0` High**, `3` Moderate (`bullmq@5.81.6` transitive `cron-parser`/`semver` — major bump only).
- **`@fleetos/web` (`--omit=dev`):** `0` Critical, **`0` High**, `0` Moderate (`0` total).
- **`@fleetos/shared-types` & `@fleetos/map-core`:** `0` total.
- **`devDependencies` (`devOnlyHighOrCrit`):** **`0` High, `0` Critical** (`js-yaml@4.3.3` & `ws@8.23.4` resolved).
- **Root Full / Prod (`--omit=dev`):** `0` Critical, `2` High (`rootFull`: `19` mod, `21` total; `rootProd`: `18` mod, `20` total) — strictly isolated to `@fleetos/mobile` transitive dependencies (`tar@7.5.24` & `image-size@1.2.1`).

## D. Trivy Scan Architecture & Local Verification
- Extended [ci-trivy-parse.mjs](./infra/scripts/ci-trivy-parse.mjs) to inspect `Vulnerabilities`, `Misconfigurations`, `Secrets`, and `Licenses`, emitting per-category counts and exact CVE/RuleID/License/Package identifiers.
- Updated [.github/workflows/ci.yml](./.github/workflows/ci.yml) to enable `--scanners vuln,secret` on `trivy-api` & `trivy-web` and added dedicated `trivy-fs` (`fs --scanners vuln,misconfig,secret,license --severity HIGH,CRITICAL`).
- Verified multi-scanner parsing & fail-closed behavior in [ci-trivy-release-gate.spec.ts](./apps/api/test/security/ci-trivy-release-gate.spec.ts) (`3/3` PASS). Live CI `trivy-api`, `trivy-web`, and `trivy-fs` execution awaits commit push.

## E. Mandatory Release Gate Verification
- Hardened [ci-release-gate.mjs](./infra/scripts/ci-release-gate.mjs) to aggregate `app-verify`, `dependency-audit`, `build-api-image`, `build-web-image`, `trivy-api`, `trivy-web`, and `trivy-fs` plus all 4 structured JSON summary artifacts.
- Emits deterministic **`READY`** / **`NOT READY`** / **`BLOCKED`** verdicts and all 18 `mandatoryChecklist` fields (`fsTrivyScan` included) without silent pass-through (`ci-trivy-release-gate.spec.ts` `3/3` PASS).

## F. Database Migration & Concurrency Controls
- Additive SQL migration `20261231000003_adaptive_fleet_hardening` validated via `prisma validate` and paired with rollback SQL; preserves all 30 `FORCE RLS` table policies.
- Live PostgreSQL `Promise.allSettled` parallel assignment race, failure audit logging, SQL CTE dashboard execution, server Inbox pagination, and GPS unpair fallback tests added in [adaptive-fleet-ops.integration.spec.ts](./apps/api/test/integration/adaptive-fleet-ops.integration.spec.ts) (bumping CI Step 14 minimum gate threshold from `29` to `31`).

## G. API, Backend & Frontend Test Execution Summary
All checks below executed locally **after final code and test edits** (`task-10971`, exit `0`; `task-10985`, exit `0`):
- `prisma validate`: VALID.
- `npm.cmd run typecheck`: `5/5` workspaces PASS (`@fleetos/api`, `@fleetos/mobile`, `@fleetos/web`, `@fleetos/map-core`, `@fleetos/shared-types`).
- `npm.cmd run lint`: `0` warnings/errors across `@fleetos/api` & `@fleetos/web`.
- `@fleetos/map-core`: `1` file, **`3` passed**, `0` failed.
- `@fleetos/mobile`: `2` files, **`5` passed**, `0` failed.
- `@fleetos/web`: `11` files, **`50` passed**, `0` failed (incl. `AdaptiveFleetPages.spec.tsx` `5/5`).
- `@fleetos/api`: `41` files passed, `12` skipped (env-gated live PG/PostGIS/Redis/MinIO suites) — **`213 passed | 31 skipped (244 total)`**, `0` failed (incl. `adaptive-hardening.spec.ts` `5/5` & `ci-trivy-release-gate.spec.ts` `3/3`).
- Combined workspace test totals: **`55` files passed | `12` skipped (`67` total) — `271 passed | 31 skipped | 0 failed (302)`**.
- `npm.cmd run build`: All 4 buildable workspaces compiled cleanly (`@fleetos/web` `27/27` Next.js static routes).
- Real-Browser MapLibre & Presentation Audit (`smoke:maplibre` Edge WebGL 2.0, `task-10985`): `WebGL 2.0` PASS, `76/76` local PNG tiles `200` (`0` failed), `0` uncaught/non-tile console errors, `centerMovedDelta: 0.00195726850483095`, `afterResize: 630 -> 755`, `/alerts` unmount cleanup verified, and **all `19` desktop + `4` mobile routes rendered cleanly with `overflowPx: 0`**.

## H. GitHub Actions CI & Security Gate Evidence
- **Pre-Hardening Reference Runs:** `Run #68` (`52902821907` on `2dbeb93`) & `Run #69` (`f0a1a4a`) passed `app-verify` (`29/29`) while failing `trivy-api`/`trivy-web` (`high=2`) and `dependency-audit` (`ws`/`js-yaml`/`tar`/`image-size`).
- **Hardening CI Run (`Run #70`, `52912294134`, commit `025efd3ef5db529231f97be36d01767e87cb9761`, `5/8` jobs `success`):**
  1. **`App Verify, Unit Tests, MapLibre Smoke, Live Integration & M-01 Restore` (`163812409673`): `completed / success`** — Live Integration Suite: **`total=31 passed=31 failed=0 skipped=0 todo=0`** across all 12 specs (incl. **`adaptive-fleet-ops.integration.spec.ts`: `3/3`** proving live PG `Promise.allSettled` parallel dispatch lock + `Trip.version` CAS + SQL CTE dashboard + MIXED isolation + Inbox pagination + deterministic GPS selection/unpair); **`M-01 Restore Drill`: `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=30 force_rls=30 roles=10`**.
  2. **`Independent API Container Build & HTTP Smoke` (`163812409597`): `completed / success`** (`fleetos-api-image`: `120,917,651` B).
  3. **`Independent Web Container Build & HTTP Smoke` (`163812410028`): `completed / success`** (`fleetos-web-image`: `191,778,279` B).
  4. **`Independent Trivy Scan — API Image` (`163812792926`): `completed / success`** — **`PASS: critical=0, high=0 (vuln/misconfig/secret/license)`** (`trivy-api-reports`: `16,705` B; **`AUDIT-NEW-54` container CVEs cleared**).
  5. **`Independent Trivy Scan — Web Image` (`163812924683`): `completed / success`** — **`PASS: critical=0, high=0 (vuln/misconfig/secret/license)`** (`trivy-web-reports`: `12,142` B; **`AUDIT-NEW-54` container CVEs cleared**).
  6. **`Independent Trivy Scan — Filesystem, Secrets, Misconfig & Licenses` (`163812409361`): `completed / failure`** — Transparently flagged `FAIL: Detected critical=0, high=37 (vuln=0/23 fixable=0/23, misconfig=0/0, secret=0/0, license=0/14) :: CVE-2025-71329(image-size@1.2.1->2.0.3), CVE-2025-71330(image-size@1.2.1->2.0.3), CVE-2026-140118..140234(tar@7.5.24->8.0.0)` (`trivy-fs-reports`: `66,354` B; newly tracks `license=0/14` under **`AUDIT-NEW-55`**).
  7. **`Independent Dependency Security Audit` (`163812409560`): `completed / failure` (`BLOCKED`)** — Fail-closed strictly on `@fleetos/mobile` `image-size@1.2.1` (`2` GHSAs) & `tar@7.5.24` (`21` GHSAs) under **`AUDIT-NEW-31`** (`dependency-audit-reports`: `19,222` B). Zero `ws` or `js-yaml` advisories remain.
  8. **`Mandatory Security & Quality Release Gate` (`163814132197`): `completed / failure` (`Release Gate BLOCKED (BLOCKED)`)** — Evaluates all upstream states cleanly and preserves `release-gate-decision` (`2,649` B). All `7` workflow artifacts preserved.

## I. Remaining Unapproved Security Blockers
- **`AUDIT-NEW-31` (`@fleetos/mobile` `tar@7.5.24` & `image-size@1.2.1`):**
  - Exact paths: `@fleetos/mobile > expo@53.0.27 > @expo/cli@0.24.24 > tar@7.5.24` (`^7.4.3`); `@fleetos/mobile > react-native@0.79.2 > @react-native/community-cli-plugin@0.79.2 > metro@0.82.5 > image-size@1.2.1` (`^1.0.2`, `metro/src/Assets.js:6,33` calls CJS default export removed in `2.x`).
  - Zero safe upgrade under Expo SDK 53 (`tar` fix requires `expo@55.0.32+`; `image-size` removal requires `metro@0.88.2+` / `expo@58.1.5` / `RN 0.89.1`), and local mobile native toolchain (`java`/`adb`/`gradle`/`xcodebuild`/`eas`) is absent (`J-05`).
  - `security/owner-security-exceptions.json` intentionally stays `approvedByOwner: false` -> `ci-dependency-audit`, `trivy-fs`, & `ci-release-gate` intentionally remain **`BLOCKED`**.
- **`AUDIT-NEW-55` (`trivy-fs` `license=0/14`):** Transitive dependency license scanner flagged `14` HIGH-severity licenses across workspace lockfiles (`misconfig=0/0`, `secret=0/0`); requires dedicated legal/license policy review.
- **Branch Protection Settings:** Unauthenticated GitHub REST query returned `HTTP 401 Unauthorized`; external Project Owner GitHub repository configuration verification remains required.

## J. Reconciled Master Issue Register & Documentation Status
- Updated [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md) preserving all `173` prior unique IDs (`0` duplicates), adding `P1-01`–`P1-03`, `P2-01`–`P2-04`, `HARDEN-08`, and `AUDIT-NEW-55`, and verifying `AUDIT-NEW-54`, `P1-01`, `P1-02`, `P2-01`–`P2-04`, and `HARDEN-08` via **Run `#70`** -> **`182` unique IDs (`0` duplicates)**.
- Reconciled [DEPENDENCY_VULNERABILITY_REPORT.md](./DEPENDENCY_VULNERABILITY_REPORT.md), [PROJECT_STATUS.md](./PROJECT_STATUS.md), and [UPDATED_PROJECT_STATUS.md](./UPDATED_PROJECT_STATUS.md).

## K. GitHub Commit & Push Verification
- Initial hardening implementation & tests committed and pushed cleanly to `OGlordchaliya/FLEETOS` (`main`) as commit **`025efd3ef5db529231f97be36d01767e87cb9761`**, followed by final CI Run `#70` documentation reconciliation commit.

## L. Explicit Production Readiness Verdict
- **FINAL RELEASE VERDICT:** **`NO-GO FOR LIVE CUSTOMER TRAFFIC` / `BLOCKED`** (blocked on `@fleetos/mobile` `AUDIT-NEW-31`, `trivy-fs` `license=0/14` `AUDIT-NEW-55`, live KMS/`clamd`/SMTP/billing/pentest/load benchmarks, and external GPS vendor sandboxes).

## M. Recommended Next Steps Before Live Commercial Customer Onboarding
1. Decide on **`AUDIT-NEW-31`** (`J-05` Expo SDK 58+ / RN 0.89 migration in a dedicated mobile upgrade sprint OR time-boxed Project Owner exception approval for non-server `@fleetos/mobile` CLI/Metro tools) and triage **`AUDIT-NEW-55`** (`trivy-fs` `14` High package license classifications).
2. Proceed in authorized order to **Adaptive Stage 2** (Routes corridor/waypoints, Trip/Maintenance CRUD completion, server pagination on `/vehicles`/`/drivers`) and external production readiness infrastructure (`clamd`, Cloud KMS, SMTP, Stripe/billing webhooks, staging K6 load & external pentest).
