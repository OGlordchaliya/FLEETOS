# FleetOS — System Architecture

## 1. Architectural Overview

FleetOS uses a modular npm-workspace monorepo separating shared domain contracts (`packages/*`) from deployable runtime applications (`apps/*`):

- **`apps/web`** — Next.js 15 (App Router, React 19, TypeScript, Tailwind CSS 4) web client for fleet operations, live tracking, analytics, and tenant administration.
- **`apps/api`** — NestJS 11 backend API (`REST /api/v1/*`, OpenAPI `/api/docs`, Socket.IO `/telemetry` gateway, and BullMQ background workers).
- **`apps/mobile`** — React Native + Expo SDK 53 (`expo-router`, `expo-secure-store`) mobile client for fleet managers and drivers (Android & iOS).
- **`packages/shared-types`** — Strict TypeScript enums, discriminated unions, RBAC role/permission matrices, DTO contracts, and `NormalizedTelemetry`.
- **`packages/map-core`** — Provider-independent map rendering and capability abstraction (`maplibre_osm`, `mapbox`, `google_maps`), strictly decoupled from GPS telemetry ingestion.

## 2. Three-Layer Separation of Concerns

1. **Presentation Layer (Web & Mobile):**
   - Form UX, client validation, routing, loading/empty/error states, and permission-aware UI visibility.
   - Never treated as an authority for business rules, tenant boundaries, or security enforcement.
2. **Application & Business Logic Layer (`apps/api`):**
   - Enforces all domain invariants (trip status transitions, odometer/fuel calculations, maintenance due thresholds, subscription entitlements, RBAC, and tenant ownership).
   - Processes telemetry asynchronously via BullMQ workers to prevent blocking HTTP ingestion.
3. **Persistence & Spatial Data Layer (PostgreSQL 16 + PostGIS 3.4 + Redis 7):**
   - Relational foreign keys, unique constraints, composite tenant indexes, PostGIS GiST spatial indexes, database transactions for multi-record mutations, and PostgreSQL Row-Level Security (RLS).
   - Redis handles short-lived last-known telemetry cache, distributed rate limiting, and BullMQ job queues.

## 3. Multi-Tenant Isolation Model

Every customer organization is an isolated tenant (`organizationId`). Isolation is enforced in depth:
1. **Verified Session Context:** Authenticated requests resolve `userId` and `organizationId` from verified JWT/session state and `OrganizationMembership` records—never from unverified client headers or body fields.
2. **Service & Repository Scoping:** All tenant-scoped services require a `TenantContext` parameter and filter every query by `organizationId`.
3. **PostgreSQL Row-Level Security (RLS):** Tenant tables enforce RLS policies tied to `current_setting('app.current_organization_id', true)` within Prisma transaction scopes.
4. **Scoped Real-Time & Storage:** Socket.IO rooms (`org:<organizationId>`), Redis keys (`fleetos:org:<organizationId>:*`), BullMQ job payloads, and object-storage prefixes (`org/<organizationId>/...`) are strictly partitioned.

## 4. Provider-Independent GPS Telemetry Architecture

- Map rendering (`packages/map-core`) only draws tiles, routes, and markers.
- Vehicle locations originate strictly from authorized GPS hardware, OEM APIs, signed webhooks, or (in dev/controlled test environments only) the FleetOS Simulator.
- All inputs pass through a `GpsProviderAdapter` -> `NormalizedTelemetry` -> 13-stage ingestion pipeline (device auth, payload validation, vehicle/org verification, timestamp & coordinate checks, dedup/out-of-order handling, persistence, WebSocket broadcast, geofence evaluation, stale/offline tracking).
- **Safety Boundary:** Remote vehicle locking, immobilization, and engine shutdown commands are omitted and explicitly prohibited in this release.

## 5. AI Fleet Assistant Boundary

- Operates through a controlled backend tool router (`AiAssistantService`) with zero raw SQL generation or direct database credentials.
- Every tool call executes with the caller's `TenantContext` and `Role` permissions, logs an `AuditLog` entry, distinguishes facts from estimates, and requires explicit confirmation tokens for state-changing actions.
