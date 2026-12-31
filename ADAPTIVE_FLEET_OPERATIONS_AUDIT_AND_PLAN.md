# FleetOS — Adaptive Fleet Operations System: Initial Repository Audit & Implementation Plan

**Audit Date:** 2026-12-31  
**Baseline Repository:** `OGlordchaliya/FLEETOS` (`main` @ `d8af686f30ad677ad800879971e0d1ad8011ce39` + local verified Phase E Batch 1 changes)  
**Scope of This Document:** Mandatory read-only audit output (Sections 1–10) prior to implementing **Next Stage 1 — Adaptive Fleet Operations**, plus dependency-ordered roadmap for Stages 2–6.

---

## 1. Existing Architecture Assessment

- **Monorepo Stack:** npm workspaces containing:
  - `apps/api`: NestJS + TypeScript REST/WebSocket API with Prisma ORM + PostgreSQL 16 + PostGIS 3.4 + Redis/BullMQ.
  - `apps/web`: Next.js 15 App Router + React + MapLibre GL JS + Tailwind CSS web dashboard (`26` built routes).
  - `apps/mobile`: Expo / React Native baseline shell (`apps/mobile/app/*` — read-mostly screens for vehicles, trips, live tracking, alerts, settings).
  - `packages/shared-types`: Shared TypeScript contracts, RBAC matrix (`Role`, `PermissionCode`, `ROLE_PERMISSIONS`), DTOs, telemetry schemas, import contracts.
  - `packages/map-core`: MapLibre style resolution and RFC 7946 GeoJSON transformers.
- **Verified Baseline Condition (Post-Phase E Batch 1 Local Run):**
  - Dual-role least-privilege database isolation (`fleetos_app` with `NOSUPERUSER NOBYPASSRLS`, `fleetos_auth` restricted via `SECURITY DEFINER` boundary functions owned by `fleetos_auth_definer`).
  - `30` tenant tables configured with `ENABLE` + `FORCE ROW LEVEL SECURITY` in migrations (`29` live CI-verified on prior commit `6856cdd`, plus `data_import_jobs` as table #30 in Batch 1 migration `20261231000001_phase_e_batch1_integrity_and_onboarding` awaiting CI PG deploy).
  - Redis + BullMQ ingestion queues, offline device sweeper, dead-letter replay, Socket.IO gateway, PostGIS spatial queries, AES-256-GCM encrypted GPS credentials, and pure-Node CSV/OOXML `.xlsx` import pipeline.

---

## 2. Adaptive Fleet Operations Gap Analysis

| Domain | Current State (Observed) | Adaptive Operations Gap (Required in Stage 1) |
|---|---|---|
| **Vehicles (§4)** | `CreateVehicleDto` and `vehicles` table require `vehicleType`, `manufacturer`, `model`, `year` (NOT NULL). `VehiclesService.create()` works without driver or GPS, and `unassignDriver()` / `listAssignments()` exist on backend. Web `/vehicles` hides `vehicleType`, lacks edit modal, unassign action, assignment history drawer, GPS badge, search/pagination, and missing-info prompts. | Make optional metadata (`manufacturer`, `model`, `year`, `vehicleType`) progressively fillable on DTO + DB (`nullable`); add progressive Web create/edit/unassign/history/search/filters, GPS status, and Data Completeness badges. |
| **Drivers (§5)** | `CreateDriverDto` and `drivers` table require `licenceNumber` (`NOT NULL`, min 4 chars). `DriversService` enforces PII redaction cleanly without `drivers:pii:read`. Web `/drivers` has create + list only (no edit, archive, linked vehicle indicator, assignment history, or completeness warnings). | Allow progressive driver creation with optional/nullable `licenceNumber`; surface missing-licence / expired-licence regulatory distinction; add Web edit, archive, assignment status, history view, and completeness badges while strictly preserving PII masking. |
| **GPS & Telematics (§6)** | `TelemetryEvent.vehicleId` is non-nullable (`NOT NULL`, `onDelete: Cascade`). `TelemetryProcessorService` **rejects** readings when `!device.vehicleId`. `TcpTelemetryService` returns `0` (`ACK=0`) for unpaired devices. `MaintenanceSweeperWorker` ignores unpaired devices (`vehicleId: { not: null }`). `computeDeviceConnectionStatus()` only emits `ONLINE`, `STALE`, `OFFLINE`, `UNCONFIGURED`. | Allow independent GPS device telemetry ingestion (`TelemetryEvent.vehicleId` nullable; store `last*` telemetry snapshot on `GpsDevice`); keep unpaired devices in `MaintenanceSweeperWorker`; preserve historical unmapped telemetry separately and support audited explicit reconciliation on pairing (`POST /gps/devices/:id/pair` + `/unpair`); implement full 6-state `LocationClassification` (`LIVE`, `LAST_KNOWN`, `STALE`, `OFFLINE`, `UNAVAILABLE`, `NOT_CONFIGURED`) so old fixes are **never** shown as live. |
| **Trips & Routes (§7)** | `Trip.vehicleId` is **non-nullable** in DB (`NOT NULL`, `onDelete: Restrict`) and **required** in `CreateTripDto`. Cannot plan a trip without a vehicle. Cannot assign/reassign vehicle or driver separately after creation. Waitlists / missing-assignment warnings / prerequisite checks before entering `ASSIGNED`/`IN_PROGRESS` are incomplete. | Make `Trip.vehicleId` nullable for `PLANNED` trips; allow progressive trip planning with neither vehicle nor driver; add `PATCH /trips/:id/assign` for later assignment/reassignment; record explicit `TripEvent` assignment history; block operational transitions (`ASSIGNED`, `IN_PROGRESS`, `DELAYED`) when prerequisites (`vehicleId`, active `driverId`) are missing; keep all reports/AI tools safe against `vehicle === null`. |
| **Adaptive Dashboard (§8)** | `DashboardSummaryView` returns basic vehicle counts (`total, active, inactive, moving, stopped, maintenance`), only `total`/`available` drivers, merged `plannedOrAssigned` trips, and **zero GPS device metrics** or missing-assignment counts. | Expand `DashboardSummaryView` and `DashboardService` strictly from DB queries to expose all Vehicle metrics (`withoutDriver`, `withoutGps`, `staleGps`, `unavailableLocation`), Driver metrics (`assigned`, `unassigned`, `incompleteProfiles`), Trip metrics (`planned`, `assigned`, `unassigned`, `cancelled`), GPS metrics (`connectedDevices`, `disconnectedDevices`, `unassignedDevices`, `lastKnownVehicles`, `staleTelemetry`, `vehiclesWithoutLocation`), completeness breakdown, and Demo-Data separation counts. |
| **Data Completeness Engine (§9)** | Does not exist. UI/dashboard offer no systematic missing-information classification or inline fix actions. | Create deterministic engine classifying `COMPLETE`, `PARTIAL`, `INCOMPLETE`, `PENDING_VERIFICATION` across Vehicles, Drivers, Trips, and GPS devices with exact operational vs regulatory messages and actionable fix links/endpoints without raising false critical alarms. |
| **Unassigned Assets Inbox (§11)** | Does not exist. Operators have no single workflow for unmapped GPS devices, driverless vehicles, unassigned trips, or pending profiles. | Build backend Inbox API + dedicated `/inbox` page + Overview callouts enabling one-step assignment/mapping/completion actions across desktop, tablet, and mobile. |
| **Demonstration Data System (§10)** | Only `SIMULATOR` telemetry ticks and RBAC `seed.ts` exist; no schema-level `DEMONSTRATION` vs `PRODUCTION` classification or safe demo provision/cleanup workflow exists. | Add strict `DataOrigin` enum (`DEVELOPMENT`, `DEMONSTRATION`, `PRODUCTION` default) across core operational/telemetry models, build explicit admin-triggered synthetic demo provisioner and safe `WHERE data_origin = 'DEMONSTRATION'` cleanup API + UI banner/controls (zero automatic injection into customer orgs, zero mixing with real GPS telemetry). |

---

## 3. Phase E Gap Analysis (`E-01` – `E-08` & `AUDIT-NEW-38` – `AUDIT-NEW-53`)

- **Completed in Batch 1:** `AUDIT-NEW-04` (`/users` UI), `AUDIT-NEW-16` (`/documents` UI), `AUDIT-NEW-40` (`Role.DRIVER` RBAC scope & `userId` linking), `AUDIT-NEW-52` (Org onboarding & locale), `AUDIT-NEW-53` (CSV/OOXML `.xlsx` import pipeline + `data_import_jobs`), plus DB uniqueness partial indexes (`vehicle_assignments`, `drivers`) and controller validation pipes (`AUDIT-NEW-38`/`41`/`42`/`48`/`49` partially completed).
- **Addressed Now in Stage 1 (Adaptive Fleet Operations):** Directly completes the flexible lifecycle & UI/DB gaps under `E-01` (Vehicles), `E-02` (Drivers), `E-03` (Assignments & History), `E-04` (Flexible Trips & Assign/Reassign), `E-08` (Adaptive Dashboard & Inbox), and `D-01`..`D-08` independent GPS compatibility (`AUDIT-NEW-38`, `AUDIT-NEW-48`, `AUDIT-NEW-49`).
- **Deferred to Next Stage 2 (Post-Stage 1 Phase E Completion):**
  - `E-04` Route map/waypoint geometry & `PATCH/DELETE /routes` (`AUDIT-NEW-45`).
  - `E-05` Fuel anomaly detection & odometer regression reconciliation (`AUDIT-NEW-46`).
  - `E-06` `MAINTENANCE_DUE` background worker, Maintenance `PATCH` & dashboard odometer sync (`AUDIT-NEW-44`).
  - `E-07` Vehicle diagnostics detail (`AUDIT-NEW-39`) & Alert acknowledgement / Notification Inbox (`AUDIT-NEW-43`).
  - `AUDIT-NEW-41` Final S3 HTTPS/retention/orphan reaper & large streaming export; `AUDIT-NEW-51` final Phase E full E2E sign-off.

---

## 4. Database Relationship Assessment

1. **`vehicles`:** Currently enforces `NOT NULL` on `vehicle_type`, `manufacturer`, `model`, `year`. Loosening `manufacturer`, `model`, `year` to nullable (keeping `registration_number` and `name` required + `CHECK (year IS NULL OR (year >= 1950 AND year <= 2100))` + default `'UNSPECIFIED'` on `vehicle_type`) preserves uniqueness `(organization_id, registration_number)` and allows minimal registration.
2. **`drivers`:** Currently enforces `licence_number NOT NULL`. Making `licence_number` nullable preserves `(organization_id, employee_id)` and `(organization_id, user_id)` partial uniqueness while supporting progressive driver creation without fake licence strings.
3. **`trips`:** `vehicle_id` is `NOT NULL ON DELETE RESTRICT`. Altering `vehicle_id` to `NULL` with `ON DELETE SET NULL` (or `RESTRICT` when referenced and `NULL` before assignment) enables `PLANNED` trips with zero assigned vehicle and preserves trip audit trails cleanly. Adding `data_origin` preserves synthetic demo separation.
4. **`gps_devices` & `telemetry_events`:**
   - Currently `telemetry_events.vehicle_id` is `NOT NULL ON DELETE CASCADE`. Making `vehicle_id` nullable (`ON DELETE SET NULL`) enables storing unassigned device telemetry safely under `(organization_id, device_id)` without attributing unknown/unmapped tracker pings to any vehicle.
   - Adding last-known snapshot columns (`last_latitude`, `last_longitude`, `last_speed_kmh`, `last_heading`, `last_ignition_on`, `last_odometer_km`, `last_accuracy_meters`, `last_fuel_level_pct`, `last_sensors_json`, `last_ingest_protocol`, `last_data_source`) onto `gps_devices` gives unmapped devices immediate telemetry & connectivity visibility without loosening `vehicle_locations` uniqueness (`vehicle_id @unique`).
   - All existing `FORCE ROW LEVEL SECURITY` (`30` tables) and PostGIS `trg_telemetry_events_sync_geom` triggers remain 100% intact (trigger already handles `NEW."latitude"`/`"longitude"` regardless of `vehicle_id`).
5. **`data_origin DataOrigin` Enum (`DEVELOPMENT | DEMONSTRATION | PRODUCTION`):** Adding `data_origin "DataOrigin" NOT NULL DEFAULT 'PRODUCTION'` (indexed where needed) to `integration_configs`, `vehicles`, `drivers`, `routes`, `trips`, `gps_devices`, `vehicle_locations`, `telemetry_events`, `fuel_records`, `maintenance_schedules`, `maintenance_records`, and `alerts` guarantees DB-level separation between real customer records and synthetic demo records.

---

## 5. GPS Integration Assessment

- **Preserved:** AES-256-GCM credentials + `v2` keyring, webhook exact raw-body HMAC + replay protection (`webhook_receipts`), SSRF DNS-pinned `OemHttpClient`, Teltonika Codec 8/8E + TLS/mTLS `TcpTelemetryGateway`, Samsara & MyGeotab cursor polling adapters, PostGIS spatial queries + geofencing, bounded client WebSocket cache (`C-14`..`C-20`), explicit external hardware/sandbox blocks (`D-04`, `D-05`, `D-06`), and zero-mock scope-lock (`SCOPE-LOCK-01`).
- **Remediated in Stage 1:** Unpaired GPS devices can connect, transmit telemetry (HTTP webhook, polling sync, TCP IMEI, simulator in dev/demo), transition `ONLINE -> STALE -> OFFLINE` in `MaintenanceSweeperWorker`, surface unmapped telemetry + `LAST_KNOWN` vs `LIVE` vs `STALE` vs `OFFLINE` vs `UNAVAILABLE` vs `NOT_CONFIGURED` cleanly in API/UI, and later reconcile onto a registered vehicle explicitly via `pairDevice`.

---

## 6. Frontend & Backend Assessment

- **API Contract Parity:** Shared DTOs/views in `@fleetos/shared-types` must be rebuilt first so NestJS API and Next.js Web stay type-aligned across flexible Vehicle/Driver/Trip/GPS fields, `LocationClassification`, `CompletenessAssessment`, `DashboardSummaryView`, `UnassignedInboxView`, and `DemoDataSummaryView`.
- **Route Safety:** `ReportsService`, `AiToolRegistry`, `VehiclesService`, `LiveTrackingPage`, `TripsPage`, and `Mobile` screens all compile against the updated `TripView.vehicleId: string | null` and guard null vehicle relations cleanly.

---

## 7. Security Assessment

- **Tenant Isolation:** Zero relaxation of PostgreSQL `FORCE ROW LEVEL SECURITY` (`30` tables), `fleetos_app` vs `fleetos_auth` role separation, or `runInTenantTransaction()`.
- **RBAC:** Every new endpoint (`PATCH /trips/:id/assign`, `/completeness/inbox`, `/demo-data/*`, `POST /gps/devices/:id/unpair`) enforces explicit `PermissionCode` decorators. Demo provision & cleanup require `ORG_MANAGE` (plus non-driver operational guard) and are strictly transactional (`WHERE organization_id = auth.organizationId AND data_origin = 'DEMONSTRATION'`).
- **Privacy & Integrity:** Progressive nullable fields NEVER fabricate PII or licence numbers (`null` stays `null`). Unmapped GPS pings NEVER silently backfill onto another vehicle without explicit pairing/reconciliation. Demo data NEVER auto-populates real organizations and NEVER tags external OEM/hardware GPS feeds as live hardware telemetry (`isSimulated: true`, `dataOrigin: DEMONSTRATION`).
- **Dependencies:** Zero new npm dependencies added — preserving `0` critical / `0` high vulnerabilities in `@fleetos/api` & `@fleetos/web`. Mobile CLI high advisories (`AUDIT-NEW-31`: `tar@7.5.24`, `image-size@1.2.1`) remain tracked separately without suppression.

---

## 8. Existing Issue Register Reconciliation (`MASTER_ISSUE_REGISTER.md`)

- Current register holds **`164` unique IDs (`0` duplicates)**: `VERIFIED: 113`, `IMPLEMENTED: 18`, `IN_PROGRESS: 5`, `OPEN: 19`, `BLOCKED: 6`, `ACCEPTED_RISK: 1`, `DEFERRED: 2`, `ACCEPTED: 0`.
- Adaptive Fleet Operations introduces tracked sub-items **`ADAPT-01` – `ADAPT-08`** mapped to `AUDIT-NEW-38`, `40`, `42`, `48`, `49`, `52`, `53` without altering historical outcomes or downgrading open external blockers.

---

## 9. Implementation Dependency Map

```text
packages/shared-types (enums, DataOrigin, LocationClassification, Completeness, Adaptive DTOs)
  ├──▶ apps/api/prisma (additive nullable columns, DataOrigin enum, migration + rollback SQL)
  │      ├──▶ packages/shared-types/completeness (shared pure completeness & classification rules)
  │      ├──▶ apps/api modules:
  │      │      ├── GPS & MaintenanceSweeperWorker (unpaired telemetry, 6-state classification, unpair/reconcile)
  │      │      ├── Vehicles & Drivers (nullable specs/licence, assignment conflict/history, search)
  │      │      ├── Trips & Reports & AI Registry (nullable vehicle on PLANNED, assign/reassign, state prereqs)
  │      │      ├── Dashboard & Operations Inbox Service (full adaptive aggregations + completeness + inbox)
  │      │      └── DemoData Module (isolated DEMONSTRATION provision + safe WHERE data_origin cleanup)
  │      └──▶ apps/api/test (unit + RLS/PostGIS/PostgreSQL integration suites across all 24 mandatory scenarios)
  └──▶ apps/web + apps/mobile compatibility:
         ├── Overview Adaptive Dashboard + Demo Banner/Controls
         ├── /inbox (Unassigned Assets & Data Completeness Resolution Center)
         ├── /vehicles, /drivers, /trips (progressive create/edit/assign/reassign/unassign/completeness UI)
         ├── /live-tracking + FleetMapPanel (6-state location classification; LAST_KNOWN != LIVE)
         ├── /integrations (device onboarding before vehicle, unmapped device telemetry & map/unmap)
         └── apps/web/test + smoke:maplibre presentation audit
```

---

## 10. Prioritized Implementation Plan (Ordered Stages)

1. **NEXT STAGE 1 — Adaptive Fleet Operations *(Authorized for Immediate Execution)*:**
   - **S1.1 Shared Contracts & Completeness Engine:** Extend `@fleetos/shared-types` with `DataOrigin`, `LocationClassification`, optional create/edit contracts, `CompletenessAssessment`, expanded `DashboardSummaryView`, `UnassignedInboxView`, `DemoDataStatusView`. Build `@fleetos/shared-types` cleanly.
   - **S1.2 Additive Database Migration & Rollback:** Create `20261231000002_adaptive_fleet_operations` + `infra/scripts/rollback-adaptive-fleet-ops.sql` altering `vehicles`, `drivers`, `trips`, `gps_devices`, `telemetry_events`, and adding `data_origin`. Validate Prisma schema and regenerate client.
   - **S1.3 Backend Services, Inbox & Demo Data Engine:** Update GPS ingestion/worker/locations, Vehicles, Drivers, Trips (`assign`), Reports/AI null-safety, DashboardService, `OperationsInboxService`, and `DemoDataService`.
   - **S1.4 Web Frontend Upgrade & Responsive Inbox:** Upgrade `/`, `/inbox` (new), `/vehicles`, `/drivers`, `/trips`, `/integrations`, `/live-tracking`, `FleetMapPanel`, `navigation.ts`, and `smoke-maplibre-browser.mjs`; verify `apps/mobile` compatibility cleanly.
   - **S1.5 Mandatory Testing, Reconciled Register & CI/CD Delivery:** Add comprehensive unit, component, and PostgreSQL integration tests covering all 24 required test cases; run all checks; reconcile `MASTER_ISSUE_REGISTER.md` & status/closure reports; commit and push to `OGlordchaliya/FLEETOS`; inspect live GitHub Actions CI run (`app-verify` including live PostgreSQL+PostGIS+Redis+MinIO + Docker + Trivy).

2. **Roadmap for Subsequent Controlled Stages *(Roadmapped Only — NOT Started Here)*:**
   - **NEXT STAGE 2 — Phase E Completion (`E-04`..`E-07`):** Route geometry edit/delete (`AUDIT-NEW-45`), Fuel anomaly detection (`AUDIT-NEW-46`), `MAINTENANCE_DUE` worker + Maintenance edit (`AUDIT-NEW-44`), Alert acknowledge + Notification Inbox (`AUDIT-NEW-43`), `AUDIT-NEW-41` S3/streaming polish, full E2E sign-off (`AUDIT-NEW-51`). *Depends on Stage 1 verification.*
   - **NEXT STAGE 3 — Mobile Application (`Phase J`):** Offline queue AsyncStorage persistence (`AUDIT-NEW-10`), interactive MapLibre mobile map, `DRIVER` self-update trip actions (`TRIPS_SELF_UPDATE`), document upload/camera, push delivery (`J-03`), Expo 58 / RN 0.89.1 upgrade or owner security sign-off (`AUDIT-NEW-31`, `J-05`).
   - **NEXT STAGE 4 — Customer & Commercial Management (`Phase K`):** Live SMTP relay (`K-01`), Stripe/Razorpay billing webhooks (`K-04`), retention enforcement, Super Admin tenant operations.
   - **NEXT STAGE 5 — Testing & Scalability (`Phase L`):** Playwright full-stack browser E2E, k6 load testing (`L-04`), DB query plan tuning, `axe-core` WCAG accessibility audit (`L-05`).
   - **NEXT STAGE 6 — Production Readiness (`Phase M`):** Live cloud KMS (`AUDIT-NEW-23`), live ClamAV (`F-05`), live OEM/hardware GPS verification (`D-04`, `D-05`, `D-06`), staging rollout & restore drill (`M-06`), external OWASP penetration test (`M-05`).
