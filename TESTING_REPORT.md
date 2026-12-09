# FleetOS — Testing Report

> **Archival Snapshot Notice (2026-12-05):** Phases 7–9 point-in-time test snapshot. For current Phase B & Phase C verification results (`79 passed | 10 skipped` Vitest across `26` files, 18-check `npm run smoke:maplibre`, and CI Run `48230297702` on `postgis/postgis:16-3.4`), see [TESTING_AND_VERIFICATION_REPORT.md](./TESTING_AND_VERIFICATION_REPORT.md), [PHASE_C_TESTING_REPORT.md](./PHASE_C_TESTING_REPORT.md), and [PHASE_C_FINAL_REMEDIATION_REPORT.md](./PHASE_C_FINAL_REMEDIATION_REPORT.md).

**Report Date:** 2026-12-05  
**Phase:** Phases 7–9 — Expo Mobile App, Dockerfiles, CI/CD & Backup Scripts

---

## 1. Executed Commands & Observed Results

| Check | Command | Exit Code | Result | Notes |
|---|---|---|---|---|
| Workspace Typecheck | `npm.cmd run typecheck` | `0` | **PASS** | All 5 workspaces (`@fleetos/api`, `@fleetos/mobile` including `app/**` & `src/**`, `@fleetos/web`, `@fleetos/map-core`, `@fleetos/shared-types`). |
| Workspace Lint | `npm.cmd run lint` | `0` | **PASS** | `@fleetos/api` ESLint (`0` errors) and `@fleetos/web` `next lint` (`No ESLint warnings or errors`). |
| Workspace Build | `npm.cmd run build` | `0` | **PASS** | `nest build`, `next build` (all 22/22 routes), `@fleetos/map-core`, `@fleetos/shared-types` all succeeded. |
| Prisma Schema Validation | `npm.cmd run prisma:validate --workspace @fleetos/api` | `0` | **PASS** | Schema validated (`apps/api/prisma/schema.prisma`) with placeholder `DATABASE_URL`. |
| Prisma Client Generation | `npm.cmd run prisma:generate --workspace @fleetos/api` | `0` | **PASS** | Generated `@prisma/client v6.5.0`. |
| Unit & Security Tests | `npm.cmd test` | `0` | **PASS (42 tests)** | 15 Vitest suites in `apps/api/test`: security/auth/guards (21), core fleet (9), GPS/telemetry/geofencing (10), and Reports CSV/AI RBAC (2). |

---

## 2. Coverage Gaps & Pending Verification

- **Live PostgreSQL Integration & RLS Tests:** Unit security tests used mocked `PrismaService`. Live `prisma migrate deploy`, `prisma:seed`, and PostgreSQL RLS enforcement tests remain pending until a PostgreSQL 16 + PostGIS 3.4 instance is available locally or in CI.
- **Email Verification & Password Reset Flows:** `AuthToken` schema is in place; SMTP/Mailpit delivery endpoints are queued for Phase 3/4.
- **Dependency Advisories:** `argon2@0.43.0` emitted a TS definition deprecation warning during install (recommend updating to `^0.43.1+`), and transitive `next`/`expo` `npm audit` findings remain open.
- **E2E (Playwright) & Mobile Runtime Tests:** Not yet implemented.
