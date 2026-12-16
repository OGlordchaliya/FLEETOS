# FleetOS — Complete Codebase Audit

> **Archival Snapshot Notice (Updated 2026-12-17):** Historical Phase B snapshot (2026-12-06). Superseded by [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md), [PROJECT_STATUS.md](./PROJECT_STATUS.md), [CROSS_PHASE_REMEDIATION_REPORT.md](./CROSS_PHASE_REMEDIATION_REPORT.md), and [REMAINING_QUALIFICATIONS.md](./REMAINING_QUALIFICATIONS.md) — latest verified commit `8e2c73e` / CI Run `49883347111` (`completed / success`, `27/27` live specs + `M-01` restore drill `postgis=3.4 rls_tables=29 force_rls=29 roles=10`).

**Audit Date:** 2026-12-06  
**Verified Baseline CI Revision:** `6cf0d97` (GitHub Actions Run `47532646302`, 25-table PostgreSQL RLS PASS across Steps 1–12; `47531384409` / `a416d13` earlier baseline PASS) + local Phase B final hardening (`migration 0006`, `fleetos_auth`, ephemeral CI secrets, atomic `webhook_receipts` transaction)  
**Host Runtime:** Windows x64, Node `v26.13.0`, `npm.cmd` `11.20.0`, `git` `2.56.0`. *(Docker Desktop, `psql`, `redis-server`, and WSL Linux distros are NOT installed on this local host; PostgreSQL 16 + PostGIS 3.4 runtime checks execute in GitHub Actions CI.)*

---

## 1. Status Legend

- **COMPLETE AND TESTED:** Implementation, validation, authorization, and automated tests pass against real dependencies (including CI PostGIS/PostgreSQL 16 for DB/RLS features).
- **IMPLEMENTED BUT NOT RUNTIME-VERIFIED:** Source code, types, production builds, and mocked unit tests pass, while live runtime integration remains pending.
- **PARTIALLY IMPLEMENTED:** Core structure exists, but critical capabilities or production integrations remain missing.
- **NOT IMPLEMENTED:** Feature does not exist in code yet.
- **BLOCKED BY EXTERNAL DEPENDENCY:** Requires external binary, vendor specification, paid API, or credentials unavailable locally.

---

## 2. Module-by-Module Audit Matrix

| Module / Area | Status | Evidence & Notes |
|---|---|---|
| Monorepo TypeScript, Lint & Build | **COMPLETE AND TESTED** | `npm.cmd run typecheck` (5/5 workspaces), `npm.cmd run lint`, `nest build`, `next build` (22/22 routes), `map-core`, `shared-types` all pass. |
| Shared Contracts (`@fleetos/shared-types`) | **COMPLETE AND TESTED** | `packages/shared-types/src/*`; strict TS, unit-tested via `rbac-matrix.spec.ts`. |
| Multi-Tenant Fail-Closed PostgreSQL RLS & Dual-Role `SECURITY DEFINER` Boundary | **COMPLETE AND TESTED** *(25-table suite verified in CI `47532646302`; `0006` dual-role hardening queued on push; Blocked Locally on Missing Host Postgres)* | Migrations `0004`–`0006`, `PrismaService` (`APP` + `AUTH` clients), `JwtAuthGuard`, `TenantContextGuard`, `AuditService`, `AuthService`, `OrganizationsService`, `GpsService`, `TelemetryGateway`. Zero user-settable GUC bypasses; `fleetos_auth` separated from `fleetos_app`; 9 SQL-validated `SECURITY DEFINER` functions owned by `NOLOGIN` `fleetos_auth_definer`; `tenant-rls.integration.spec.ts` (`7` tests) exercises all 25 tenant tables, role boundaries, and live `webhook_receipts` transaction atomicity. |
| Database Credential Provisioning & Fail-Closed Secret Config | **COMPLETE AND TESTED** *(Verified locally & CI `provision-db-roles.sh`)* | Zero hardcoded passwords in migrations or CI (`openssl rand -hex 24` ephemeral per run); `infra/scripts/provision-db-roles.{sh,ps1}` binds distinct `fleetos_app` & `fleetos_auth` passwords cleanly via `psql -v`; `security.config.ts` requires distinct `DATABASE_URL` & `AUTH_DATABASE_URL` and rejects placeholders in `staging` & `production`. |
| GPS Webhook Raw-Body Capture, HMAC & Atomic Replay Protection | **COMPLETE AND TESTED** *(Service/HTTP verified; DB transaction test added to CI suite; Commercial OEM Connectors Blocked Externally)* | `apps/api/src/main.ts` (`rawBody: true`, `256kb` webhook parser), `gps.controller.ts`, `gps.service.ts`, `telemetry-processor.service.ts`, `gps-provider-adapter.interface.ts`. Atomic single-transaction `webhook_receipts` + `processReadingsInTransaction` rolls back receipts on error, rejects archived vehicles, emits side effects post-commit, and passes HTTP/unit tests in `webhook-security.spec.ts` (`5` specs). |
| Authentication, Sessions, Argon2id & MFA | **IMPLEMENTED BUT NOT RUNTIME-VERIFIED** | Routes DB auth/token operations through `PrismaService.getAuthClient()` (`fleetos_auth`); unit-tested (Argon2id, 5-attempt lockout, MFA challenge, refresh reuse revocation); live email dispatch (Phase K) & `POST /auth/logout-all` (Phase G) pending. |
| RBAC & Guards (`JWT`, `Tenant`, `Permissions`) | **IMPLEMENTED BUT NOT RUNTIME-VERIFIED** | Unit-tested in `tenant-rbac-guards.spec.ts`; audits cross-tenant spoofing & `SUPER_ADMIN_TENANT_ACCESS`. Dedicated Super Admin console scheduled for Phase K. |
| Core Fleet CRUD (Vehicles, Drivers, Trips, Routes, Fuel, Maintenance, Alerts, Dashboard) | **IMPLEMENTED BUT NOT RUNTIME-VERIFIED** | Unit-tested with mocked Prisma; end-to-end API DB workflow tests scheduled for later phases. |
| PostGIS Spatial Schema & Queries | **PARTIALLY IMPLEMENTED** | Spatial math implemented in TypeScript (`geofence-geometry.ts`); PostGIS `geometry` columns & `GiST` indexes scheduled for Phase C. |
| Redis & BullMQ Background Workers | **NOT IMPLEMENTED** | `bullmq` / `ioredis` queues & workers scheduled after Phase B gate. |
| Geographic Map UI (`@fleetos/map-core`, `FleetMapPanel`) | **PARTIALLY IMPLEMENTED** | `FleetMapPanel.tsx` still uses `<svg>` rather than MapLibre GL JS (Phase C). |
| Private Document Storage (MinIO / S3) | **PARTIALLY IMPLEMENTED** | Metadata registry only; S3/MinIO uploads, magic bytes & AV hooks scheduled for Phase F. |
| Reports & Exports (CSV / PDF) | **PARTIALLY IMPLEMENTED** | 7 reports + formula-safe CSV export exist; PDF export scheduled for Phase I. |
| AI Fleet Assistant | **PARTIALLY IMPLEMENTED** | Keyword router with RBAC scope only; configurable LLM tool calling scheduled for Phase H. |
| Notifications & Email Delivery | **PARTIALLY IMPLEMENTED** | Schema & in-app alert storage exist; SMTP/Mailpit & push delivery scheduled for Phase K. |
| Web Frontend (`apps/web`) | **IMPLEMENTED BUT NOT RUNTIME-VERIFIED** | 22 Next.js App Router pages compile (`next build`); Playwright browser E2E pending (Phase L). |
| Mobile App (`apps/mobile`) | **PARTIALLY IMPLEMENTED** | Expo Router screens & SecureStore auth (`tsc --noEmit` passes); offline sync queue & Android/iOS builds pending (Phase J). |
| Subscriptions & Super Admin | **PARTIALLY IMPLEMENTED** | `EntitlementService` quota checks work; billing lifecycle & Super Admin UI pending (Phase K). |
| Local PostgreSQL / Redis / OEM Hardware Execution | **BLOCKED BY EXTERNAL DEPENDENCY** | Local Windows host lacks Docker, PostgreSQL, Redis, MinIO, SMTP, and external OEM GPS credentials. |
