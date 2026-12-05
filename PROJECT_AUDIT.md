# FleetOS — Initial Project Audit & Prioritized Implementation Plan

**Audit Date:** 2026-12-05  
**Git Baseline:** Commit `9f70436` on `main` (with 1 unstaged local modification in `apps/api/tsconfig.build.json`)

---

## 1. Executive Summary

FleetOS is currently an **early Phase 1 monorepo scaffold** using npm workspaces (`apps/api`, `apps/web`, `apps/mobile`, `packages/shared-types`, `packages/map-core`). Only a minimal NestJS health endpoint, a minimal Next.js status page, an Expo placeholder screen, shared TypeScript enums/interfaces, and initial documentation/Docker templates exist today.

No database ORM (`prisma`), migrations, authentication, RBAC, multi-tenant enforcement, fleet domain modules, GPS ingestion pipeline, WebSockets, or CI/CD workflows exist in code yet.

---

## 2. Inspected Stack & Tooling Inventory

| Area | Current Implementation | Status |
|---|---|---|
| Runtime & Monorepo | Node `v26.13.0`, `npm.cmd` `11.20.0`, npm workspaces | Active (`npm.ps1` blocked by Windows execution policy; use `npm.cmd`) |
| TypeScript Base | `tsconfig.base.json` (`strict: true`, `noUncheckedIndexedAccess: true`, `noImplicitOverride: true`) | Active |
| Backend (`apps/api`) | NestJS `^11.0.12`, `@nestjs/swagger`, `@nestjs/throttler`, `helmet`, `class-validator`, `vitest` | Skeleton only; `nest build` currently fails (see defects) |
| Frontend (`apps/web`) | Next.js `^15.2.3`, React `^19.0.0`, Tailwind CSS `^4.0.14`, `lucide-react` | Skeleton only; 1 route (`/`) |
| Mobile (`apps/mobile`) | Expo `~53.0.0`, `expo-router`, `expo-secure-store`, React Native `0.79.2` | Skeleton only; 1 screen (`app/index.tsx`) |
| Shared Packages | `@fleetos/shared-types`, `@fleetos/map-core` | Minimal contracts & map capability helper |
| Infrastructure | `docker-compose.yml`, `infra/docker/postgres-init.sql`, `.env.example` | Templates present; `docker`, `psql`, `redis-server` not installed in local `PATH` |

---

## 3. Feature Classification Matrix

Status definitions:
- **WORKING**: Implemented and verified by automated checks/tests.
- **NEEDS IMPROVEMENT**: Exists partially or contains defects/broken build/incomplete controls.
- **MISSING**: Not yet implemented in code.
- **NEEDS REAL-WORLD VERIFICATION**: Code exists or is planned, requiring external hardware/credentials/runtime validation.

| Domain / Feature | Classification | Evidence & Findings |
|---|---|---|
| Monorepo TypeScript Typecheck (`typecheck`) | **WORKING** | Passed across all 5 workspaces (`tsc --noEmit`). |
| Workspace Linting (`lint`) | **WORKING** | Passed across `@fleetos/api` and `@fleetos/web`. |
| Backend Health Service (`GET /api/v1/health`) | **WORKING** | Implemented in `apps/api/src/health/*`; verified by 1 Vitest unit test (`health.service.spec.ts`). |
| Next.js Web Production Build (`apps/web`) | **WORKING** | `next build` succeeded; `/` queries `/api/v1/health` dynamically. |
| API Production Build (`apps/api` `nest build`) | **NEEDS IMPROVEMENT** | **BROKEN:** `apps/api/tsconfig.build.json` has stray ` m{` on line 1, and `nest build` emits Windows path separator mismatch (`D:/... === D:\...`). |
| API Security Middleware (`main.ts`, `app.module.ts`) | **NEEDS IMPROVEMENT** | `helmet`, `ValidationPipe`, CORS, and `ThrottlerModule` exist, but `ThrottlerGuard` is not bound globally (`APP_GUARD`), no request size limits, no auth/session/CSRF controls. |
| Shared Domain Contracts (`@fleetos/shared-types`) | **NEEDS IMPROVEMENT** | Defines 8 roles (`Role`) and `NormalizedTelemetry`, but missing `DISPATCHER` / `ACCOUNTANT` roles from updated spec, API DTOs, error shapes, and entity types. |
| Map Abstraction (`@fleetos/map-core`) | **NEEDS IMPROVEMENT** | Capability metadata only; no rendering adapter, marker/route/geofence interfaces, or map UI components yet. |
| Mobile App (`apps/mobile`) | **NEEDS IMPROVEMENT** | Placeholder `index.tsx` passes `tsc --noEmit`; no navigation, auth, secure storage usage, API client, or fleet screens; `expo` runtime not tested on device/emulator. |
| Database, Prisma, PostGIS & RLS | **MISSING** | No `prisma` package, `schema.prisma`, migrations, PostGIS queries, Redis client, or BullMQ workers exist. |
| Authentication, Sessions & MFA | **MISSING** | No register, login, logout, Argon2id hashing, JWT/refresh rotation, MFA, email verification, or password reset. |
| RBAC & Multi-Tenant Isolation | **MISSING** | No tenant context, RBAC guards, org membership checks, or cross-tenant isolation tests. |
| Core Fleet Modules (Vehicles, Drivers, Trips, Routes, Fuel, Maintenance, Documents, Alerts, Dashboard) | **MISSING** | No backend modules, DB tables, or UI pages exist. |
| GPS Integration Engine & Simulator | **MISSING** | No `GpsProviderAdapter`, telemetry ingestion pipeline, deduplication, staleness/offline detection, WebSocket gateway, or simulator. |
| Geofencing (PostGIS) | **MISSING** | No geofence CRUD or spatial entry/exit evaluation. |
| Reports, Analytics & Exports | **MISSING** | No reporting queries, charts, CSV/PDF exports. |
| AI Fleet Assistant | **MISSING** | No controlled backend tool router or chat interface. |
| Subscriptions & Billing Entitlements | **MISSING** | No subscription models, entitlement guards, or usage limits. |
| CI/CD, E2E, Security & Load Tests | **MISSING** | No `.github/workflows`, Playwright tests, Supertest tenant tests, or backup scripts. |
| Real GPS Hardware / OEM Telematics / Cloud Hosting | **NEEDS REAL-WORLD VERIFICATION** | Requires Docker/Postgres/Redis locally, authorized GPS vendor docs/credentials, cloud storage, and device testing. |

---

## 4. Prioritized Implementation Plan

1. **Immediate (Phase 2 — Architecture & Security Foundation):**
   - Fix `apps/api/tsconfig.build.json` and NestJS Windows build configuration so `npm.cmd run build` passes cleanly across all workspaces.
   - Install Prisma, PostgreSQL driver, Redis/BullMQ, Argon2, JWT, and cookie/CSRF security packages.
   - Design and implement normalized PostgreSQL + PostGIS Prisma schema (`DATABASE_DESIGN.md`), migrations, and RLS foundation.
   - Implement Authentication (Argon2id, JWT + rotating refresh sessions, TOTP MFA, rate-limited auth routes, audit logs), RBAC (including `DISPATCHER`, `ACCOUNTANT`, `VIEWER` and core fleet roles), and strict multi-tenant guards + negative cross-tenant tests.
2. **Phase 3 — TypeScript & Backend Foundation:**
   - Standardize shared typed request/response contracts, discriminated union result/error envelopes, centralized NestJS exception filter, structured logger (with secret redaction), and Swagger/OpenAPI schemas.
3. **Phase 4 — Core Fleet Functionality:**
   - Implement Vehicles, Drivers (with PII RBAC), Trips & Routes (backend-validated state machine), Fuel (source-tagged), Maintenance, Documents (private validated storage), Alerts (deduplicated), and DB-backed Dashboard KPIs.
4. **Phase 5 — GPS Integration & Live Tracking:**
   - Build `GpsProviderAdapter` registry, validation/deduplication/out-of-order ingestion pipeline, BullMQ worker, Redis last-known state, stale/offline state machine, Socket.IO `org:<id>` gateway, history playback, and clearly labeled dev-only Simulator.
5. **Phase 6 — Frontend & Mobile:**
   - Build FleetOS UI design system, responsive 17-section AppShell, connected web workflows, and React Native/Expo mobile screens with `expo-secure-store` and offline resilience.
6. **Phase 7 — Advanced Functionality:**
   - PostGIS Geofencing, Reports & Analytics (CSV/PDF), Subscription Entitlements (backend-enforced), and controlled AI Fleet Assistant.
7. **Phase 8–10 — QA, Security Testing, Staging & Production Readiness:**
   - Unit, integration, cross-tenant security, Playwright E2E, performance tests, CI/CD, backup/restore verification, and production checklist sign-off.
