# FleetOS — System Architecture

## 1. High-Level Architecture

```text
+-----------------------+       +-------------------------+
|   Web App (Next.js)   |       |  Mobile App (Expo RN)   |
|  REST + Socket.IO     |       |   REST + Socket.IO      |
+-----------+-----------+       +------------+------------+
            |                                |
            +---------------+----------------+
                            | HTTPS / WSS
                            v
+---------------------------------------------------------+
|                 NestJS Backend (apps/api)               |
|  - Auth & MFA Guard        - RBAC & Entitlement Guard   |
|  - Tenant Context Guard    - REST v1 + OpenAPI          |
|  - WebSocket Gateway       - AI Controlled Tool Router  |
+----+-----------------------+-----------------------+----+
     |                       |                       |
     v                       v                       v
+---------+           +-------------+         +---------------+
|  Redis  |           | PostgreSQL  |         | Object Store  |
| Cache + |           | + PostGIS   |         | (S3 / MinIO)  |
| BullMQ  |           | + RLS       |         +---------------+
+----+----+           +-------------+
     |
     v
+---------------------------------------------------------+
|             BullMQ Background Workers                   |
|  - Telemetry Ingestion & Normalization                  |
|  - PostGIS Geofence Evaluation                          |
|  - Alert Deduplication & Dispatch (In-App/Email/Push)   |
|  - Scheduled Expiry/Maintenance/Offline Checks          |
|  - Report CSV/PDF Generation                            |
+---------------------------------------------------------+
     ^
     | NormalizedTelemetry
+----+----------------------------------------------------+
|       Provider-Independent GPS Integration Engine       |
|  - SimulatorAdapter (dev/testing, tagged isSimulated)   |
|  - GenericWebhookAdapter (HMAC verified)                |
|  - Future OEM / Hardware Adapters (feature-gated)       |
+---------------------------------------------------------+
```

## 2. Multi-Tenant Isolation Model

Every customer organization is a tenant (`Organization.id`). Isolation is enforced at **three layers**:
1. **Request Authentication & Context:** JWT carries `userId`, `sessionId`, `activeOrganizationId`, and role bindings verified against `OrganizationMember` on every request.
2. **Application Service Layer:** Every repository query requires an explicit `TenantContext` (`organizationId`) derived exclusively from the verified server-side session—never from mutable request body/query params (except `PLATFORM_SUPER_ADMIN` explicit audited impersonation/support scopes).
3. **Database Layer (PostgreSQL RLS):** Tenant-scoped tables carry `organization_id` and Row-Level Security policies bound to `current_setting('app.current_organization_id', true)` inside Prisma transactions for defense in depth.

## 3. Provider-Independent Maps Abstraction (`packages/map-core`)

FleetOS separates **map rendering & geocoding** from **GPS telemetry**:
- `MapProvider` interface abstracts tile rendering, markers, polylines, geofence polygons, and bounds fitting.
- Initial adapters:
  - `MapLibreOsmAdapter` (default zero-API-key adapter for local dev using OpenStreetMap/MapLibre styles).
  - `MapboxAdapter` / `GoogleMapsAdapter` (configurable via environment keys).
- Routing/traffic estimates are tagged with provider capability metadata so FleetOS never claims unsupported accuracy.

## 4. Provider-Independent GPS Telemetry Engine

See [GPS_INTEGRATION.md](./GPS_INTEGRATION.md) for the complete adapter contract. Key guarantees:
- Every adapter maps raw vendor payloads into `NormalizedTelemetry` (`vehicleId`, `deviceId`, `lat`, `lng`, `speedKmh`, `heading`, `ignitionOn`, `odometerKm`, `accuracyMeters`, `recordedAt`, `dataSource`, `isSimulated`, `connectionStatus`).
- **Simulation Isolation:** Simulated telemetry is tagged `isSimulated = true` and `dataSource = 'SIMULATOR'`. UI badges and reports explicitly label simulated data and never present it as live hardware tracking.
- **No Remote Vehicle Control:** Remote locking, immobilization, or engine shutdown are explicitly omitted in v1. An internal capability registry marks `REMOTE_COMMANDS` as disabled pending OEM authorization, hardware certification, and safety review.

## 5. AI Fleet Assistant Architecture

- Exposed via `POST /api/v1/ai/query` and `POST /api/v1/ai/confirm`.
- Does **not** generate raw SQL or hold direct database credentials.
- Uses a fixed catalog of permission-checked, tenant-scoped query handlers (e.g., `getInactiveVehicles`, `getMaintenanceDue`, `getDelayedTrips`, `getExpiringDocuments`, `getMonthlyFleetSummary`, `compareFuelExpenses`).
- Distinguishes verified DB aggregates (`source: "DATABASE_RECORD"`) from estimates (`source: "ESTIMATE"`), cites entity IDs and date ranges, prompts when ambiguous, and requires explicit confirmation tokens for any suggested state change.

## 6. Subscription & Entitlements

Plans: `FREE_TRIAL`, `STARTER`, `PROFESSIONAL`, `ENTERPRISE`.
Limits enforced server-side via `EntitlementService`:
- `maxVehicles`, `maxUsers`, `maxGpsDevices`, `telemetryRetentionDays`, `advancedAnalyticsEnabled`, `apiAccessEnabled`, `aiAssistantEnabled`.
No live payment processor is integrated until billing vendor, pricing rules, and credentials are approved.
