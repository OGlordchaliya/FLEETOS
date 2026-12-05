# FleetOS — Implementation Gap Report

**Date:** 2026-12-05

## Prioritized Remediation Backlog

| Priority | Phase | Current Status & Remaining Work | Target Files |
|---|---|---|---|
| **P0 (CRITICAL)** | Phase B | **Code/SQL/Tests Implemented; Live DB Execution Blocked Locally:** Fail-closed RLS (`FORCE RLS` across 25 tables), `SECURITY DEFINER` boundary (`fleetos_auth_definer`), password-free migrations + `provision-db-roles`, strict staging/prod secret config, and `tenant-rls.integration.spec.ts` implemented; requires Docker/PostgreSQL 16 (or CI) to pass live DB runtime gate. | `apps/api/prisma/migrations/20261205000004..000005`, `infra/scripts/provision-db-roles.*`, `apps/api/src/prisma/prisma.service.ts`, `apps/api/test/integration/tenant-rls.integration.spec.ts` |
| **P0 (CRITICAL)** | Phase B (GPS) | **Implemented & HTTP/Unit-Tested:** Raw-body capture (`256kb` webhook limit), exact-byte HMAC verification (`GENERIC_WEBHOOK`, `THIRD_PARTY_WEBHOOK`), `±300s` replay window, `webhook_receipts` deduplication, strict schema validation, and secret-free audit logs (`webhook-security.spec.ts`). Live DB `webhook_receipts` write awaits Postgres. | `apps/api/src/main.ts`, `apps/api/src/gps/*`, `apps/api/test/gps/webhook-security.spec.ts` |
| **P1 (HIGH)** | Phase C *(Wait for Phase B DB Gate)* | Replace SVG `FleetMapPanel.tsx` with MapLibre GL JS + OSM tiles + clustering + route/geofence layers; add PostGIS `geometry` columns (`Point`, `LineString`, `Geometry`) & GiST indexes. | `apps/web/src/components/map/FleetMapPanel.tsx`, `apps/api/prisma/migrations/*`, `apps/api/src/geofences/*` |
| **P1 (HIGH)** | Phase D | Install `ioredis` + `bullmq` and build workers for async telemetry ingestion, geofence checks, alerts, notifications, reminders, and offline detection. | `apps/api/package.json`, `apps/api/src/workers/*`, `apps/api/src/gps/*` |
| **P1 (HIGH)** | Phase F | Replace metadata-only `DocumentsService` with S3/MinIO private bucket upload/download, magic-byte inspection, signed/streamed access, and AV scan hooks. | `apps/api/src/documents/*`, `apps/api/src/storage/*` |
| **P2 (MEDIUM)** | Phase G | Add `POST /auth/logout-all`, active session management UI, and live PostgreSQL auth integration tests. | `apps/api/src/auth/*` |
| **P2 (MEDIUM)** | Phase H | Replace keyword-matched `AiAssistantService` with configurable LLM tool-calling orchestrator & prompt-injection guardrails. | `apps/api/src/ai/*` |
| **P2 (MEDIUM)** | Phase I–K | PDF report export, SMTP/Mailpit email delivery, notification preferences, Super Admin audited console, and Mobile offline sync queue. | `apps/api/src/{reports,notifications,admin}/*`, `apps/web/*`, `apps/mobile/*` |
| **P2 (MEDIUM)** | Phase L–M | Playwright E2E suite, Android/iOS build checks, load/performance tests, and backup restoration execution. | `tests/e2e/*`, `.github/workflows/ci.yml` |
