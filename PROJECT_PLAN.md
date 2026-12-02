# FleetOS — Project Plan & Development Roadmap

## 1. Product Scope & Target Customers

FleetOS serves transport, logistics, truck/bus fleets, corporate fleets, SMB owners, enterprise operators, and third-party fleet management providers across:
- Responsive Web Application (`apps/web`)
- Shared Backend & Telemetry Engine (`apps/api`)
- Cross-platform Mobile App for Android & iOS (`apps/mobile`)

## 2. Selected Technology Stack

| Layer | Technology | Target Version | Rationale |
|---|---|---|---|
| Runtime | Node.js + TypeScript | Node 22+ (local `v26.13.0`), TS `5.8` | Unified language across web, API, workers, and mobile |
| Monorepo | npm Workspaces | npm `11.x` | Native zero-install workspace management |
| Web Frontend | Next.js (App Router), React, Tailwind CSS, Radix/shadcn | Next `15.x`, React `19.x`, Tailwind `4.x` | SSR/App Router performance, strong TS ergonomics, accessible UI |
| Backend API | NestJS, REST + Socket.IO, Zod/class-validator | NestJS `11.x` | Modular DI, guards, OpenAPI Swagger, WebSocket gateways |
| Database | PostgreSQL + PostGIS + Prisma ORM | PG `16`, PostGIS `3.4`, Prisma `6.x` | Relational integrity, RLS tenant isolation, native geospatial queries |
| Cache & Queues | Redis + BullMQ | Redis `7.x`, BullMQ `5.x` | Live state caching, rate limiting, geofence/alert/report queues |
| Mobile | React Native + Expo | Expo SDK `52+` | Single codebase for Android & iOS with OTA/EAS build support |
| Maps Abstraction | `packages/map-core` | MapLibre / Mapbox / Google Maps | Decoupled rendering and geocoding/routing capabilities |

## 3. Phased Execution Roadmap

### Phase 1 — Project Foundation (Current)
- Inspect workspace and local toolchain.
- Initialize Git, npm workspace structure, shared TypeScript/ESLint/Prettier configuration.
- Create `.env.example`, `docker-compose.yml` (PostgreSQL+PostGIS, Redis, Mailpit, MinIO).
- Scaffold `apps/web`, `apps/api`, `apps/mobile`, `packages/shared-types`, `packages/map-core`.
- Establish core documentation suite.
- **Exit Criteria:** Clean workspace install, lint/typecheck passing across workspaces, Docker services defined.

### Phase 2 — UI & Design System
- Define FleetOS design tokens (brand palette, typography, spacing, status semantics, dark/light contrast).
- Build reusable UI primitives (buttons, cards, tables, forms, modals, toasts, charts, status pills).
- Implement responsive AppShell (sidebar with all 17 navigation items, topbar, global search, notification drawer, user/org switcher).
- Build initial scaffolded views connected to real API health/session endpoints.
- **Exit Criteria:** All 17 navigation routes accessible, responsive on mobile/tablet/desktop, zero decorative dead controls.

### Phase 3 — Backend, Database & Multi-Tenant Auth
- Author full Prisma schema + PostGIS SQL migrations + PostgreSQL Row-Level Security (RLS) policies.
- Implement Argon2id auth, JWT + rotating refresh sessions, MFA (TOTP), email verification, password reset.
- Implement RBAC (8 roles) + Tenant Isolation Guard + Audit Logging + Subscription Entitlement Guards.
- Generate OpenAPI/Swagger documentation at `/api/docs`.
- **Exit Criteria:** Auth flows, RBAC, and cross-tenant isolation tests pass 100%.

### Phase 4 — Core Fleet Modules
- Vehicles (profiles, compliance expiries, documents, assignment, archive).
- Drivers (profiles, PII RBAC protection, licences, availability, assignment).
- Trips & Routes (lifecycle states, planned vs. recorded route, stops, distance/duration).
- Fuel Management (sensor vs. manual source flagging, L/100km or km/L, cost/km, monthly reports).
- Maintenance (schedules, odometer/date reminders, repair & parts/labour logs, downtime tracking).
- Documents (presigned object storage / validated uploads, expiry tracking).
- Alerts Engine (deduplication, priorities, in-app + email + push channels).
- Dashboard aggregations strictly backed by PostgreSQL queries.
- **Exit Criteria:** End-to-end CRUD + RBAC + unit/integration tests pass for every module.

### Phase 5 — GPS Integration Engine & Live Tracking
- Implement `GpsProviderAdapter` interface + `NormalizedTelemetry` validator.
- Build Simulated GPS Provider (strictly tagged `isSimulated: true`, `dataSource: 'SIMULATOR'`).
- Build generic Webhook / HTTP Pull adapter template + credential encryption (AES-256-GCM envelope).
- Build 10-step GPS Hardware & Customer Onboarding flow.
- Implement Redis last-known-position cache + WebSocket live room per organization + historical playback + offline/stale/invalid coordinate handling.
- **Exit Criteria:** Live tracking map updates via WebSockets, stale/offline states clearly marked, simulator isolated from real hardware telemetry.

### Phase 6 — Advanced Features
- Geofencing (PostGIS `ST_Contains` / `ST_DWithin`, entry/exit state machine, anti-flap deduplication).
- Reports & Analytics (interactive charts, filtered tables, authorized CSV and PDF exports).
- Integrations console (provider registry, device health, webhook logs).
- AI Fleet Assistant (controlled query tools, strict org/RBAC scope, fact vs. estimate labeling, citation, confirmation gate).
- **Exit Criteria:** Geofence triggers verified with PostGIS tests, exports respect RBAC, AI cannot bypass tenant boundaries.

### Phase 7 — Mobile Application (Android & iOS)
- Expo Router app sharing `packages/shared-types` and backend REST/WebSocket APIs.
- Secure token storage (`expo-secure-store`), fleet overview, vehicles, live tracking map, trips, alerts, driver view, maintenance reminders, push notifications, offline/retry handling.
- Explicit foreground-only permission disclosure for any driver location feature.
- **Exit Criteria:** Typecheck, unit tests, and Expo prebuild/export checks pass.

### Phase 8 — Security, Quality & Performance Hardening
- Cross-tenant penetration & authorization test suite.
- Rate-limiting, CSRF/CORS/CSP headers, dependency audit (`npm audit`), input fuzzing.
- Playwright E2E suite for critical workflows.
- Load testing telemetry ingestion & WebSocket fan-out.
- **Exit Criteria:** Security checklist signed off; all test suites green.

### Phase 9 — Deployment Preparation
- Production Dockerfiles (multi-stage, non-root), CI/CD GitHub Actions pipelines.
- Database migration & automated backup/restore verification script.
- Staging/Production runbooks and monitoring hooks.
- **Exit Criteria:** Reproducible build, migration, and backup restoration verified.
