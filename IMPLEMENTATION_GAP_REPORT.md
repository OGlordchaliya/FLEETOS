# FleetOS — Implementation Gap Report

> **Archival Snapshot Notice (Updated 2026-12-17):** Historical pre-Phase C gap snapshot (2026-12-06). Current remaining gaps and prioritized P0–P3 qualifications are tracked in [REMAINING_QUALIFICATIONS.md](./REMAINING_QUALIFICATIONS.md), [CROSS_PHASE_REMEDIATION_REPORT.md](./CROSS_PHASE_REMEDIATION_REPORT.md), and [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md) (latest verified commit `8e2c73e` / CI Run `49883347111`).

**Date:** 2026-12-06

## Prioritized Remediation Backlog

| Priority | Phase | Current Status & Remaining Work | Target Files |
|---|---|---|---|
| **P0 (CRITICAL)** | Phase B | **25-table CI-Verified (`47532646302`) + Final Hardening Queued on Push:** Fail-closed RLS (`FORCE RLS` across 25 tables), dual-role `fleetos_app` vs `fleetos_auth` + `SECURITY DEFINER` boundary (`fleetos_auth_definer`, `migration 0006`), password-free migrations & ephemeral CI credentials (`provision-db-roles.*`, `ci.yml`), strict staging/prod `DATABASE_URL` + `AUTH_DATABASE_URL` config checks, `seed.ts` ESM fix, and 7-test `tenant-rls.integration.spec.ts`. Local host lacks Postgres/Docker; verified via CI `postgis/postgis:16-3.4`. | `apps/api/prisma/migrations/20261205000004..000006`, `infra/scripts/provision-db-roles.*`, `apps/api/src/prisma/prisma.service.ts`, `apps/api/test/integration/tenant-rls.integration.spec.ts` |
| **P0 (CRITICAL)** | Phase B (GPS) | **Implemented, HTTP/Unit-Tested & Live DB Transaction Test Queued on Push:** Raw-body capture (`256kb` webhook limit), exact-byte HMAC verification (`GENERIC_WEBHOOK`, `THIRD_PARTY_WEBHOOK`), `±300s` replay window, atomic single-transaction `webhook_receipts` + `processReadingsInTransaction` rollback recovery, `P2002` replay deduplication, archived-vehicle rejection, post-commit-only side effects, and secret-free audit logs (`webhook-security.spec.ts` + live DB test #7 in `tenant-rls.integration.spec.ts`). | `apps/api/src/main.ts`, `apps/api/src/gps/*`, `apps/api/test/gps/webhook-security.spec.ts`, `apps/api/test/integration/tenant-rls.integration.spec.ts` |
| **P1 (HIGH)** | Phase C *(Wait for Phase B Gate & User Approval)* | Replace SVG `FleetMapPanel.tsx` with MapLibre GL JS + OSM tiles + clustering + route/geofence layers; add PostGIS `geometry` columns (`Point`, `LineString`, `Geometry`) & GiST indexes. | `apps/web/src/components/map/FleetMapPanel.tsx`, `apps/api/prisma/migrations/*`, `apps/api/src/geofences/*` |
| **P1 (HIGH)** | Phase D | Install `ioredis` + `bullmq` and build workers for async telemetry ingestion, geofence checks, alerts, notifications, reminders, and offline detection. | `apps/api/package.json`, `apps/api/src/workers/*`, `apps/api/src/gps/*` |
| **P1 (HIGH)** | Phase F | Replace metadata-only `DocumentsService` with S3/MinIO private bucket upload/download, magic-byte inspection, signed/streamed access, and AV scan hooks. | `apps/api/src/documents/*`, `apps/api/src/storage/*` |
| **P2 (MEDIUM)** | Phase G | Add `POST /auth/logout-all`, active session management UI, and live PostgreSQL auth integration tests. | `apps/api/src/auth/*` |
| **P2 (MEDIUM)** | Phase H | Replace keyword-matched `AiAssistantService` with configurable LLM tool-calling orchestrator & prompt-injection guardrails. | `apps/api/src/ai/*` |
| **P2 (MEDIUM)** | Phase I–K | PDF report export, SMTP/Mailpit email delivery, notification preferences, Super Admin audited console, and Mobile offline sync queue. | `apps/api/src/{reports,notifications,admin}/*`, `apps/web/*`, `apps/mobile/*` |
| **P2 (MEDIUM)** | Phase L–M | Playwright E2E suite, Android/iOS build checks, load/performance tests, and backup restoration execution. | `tests/e2e/*`, `.github/workflows/ci.yml` |
