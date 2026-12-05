# FleetOS — Implementation Gap Report

**Date:** 2026-12-05

## Prioritized Remediation Backlog

| Priority | Phase | Gap Identified in Codebase | Target Files |
|---|---|---|---|
| **P0 (CRITICAL)** | Phase B | RLS policies in migrations `001`–`003` use fail-open `COALESCE(current_setting(...), '') = '' OR ...`, omit `FORCE ROW LEVEL SECURITY`, and lack a `NOBYPASSRLS` application role + live PostgreSQL RLS integration tests. | `apps/api/prisma/migrations/*`, `apps/api/src/prisma/prisma.service.ts`, `apps/api/src/security/*`, `apps/api/test/integration/*` |
| **P1 (HIGH)** | Phase C | `FleetMapPanel.tsx` uses `<svg>` grid projection instead of MapLibre GL JS + OSM tiles + clustering + route/geofence layers; PostGIS `geometry` columns (`Point`, `LineString`, `Geometry`) & GiST indexes are missing from migrations. | `apps/web/src/components/map/FleetMapPanel.tsx`, `apps/api/prisma/migrations/*`, `apps/api/src/geofences/*` |
| **P1 (HIGH)** | Phase D | Redis (`ioredis`) and BullMQ workers are not installed or wired for async telemetry ingestion, geofence checks, alerts, notifications, reminders, and offline detection. | `apps/api/package.json`, `apps/api/src/workers/*`, `apps/api/src/gps/*` |
| **P1 (HIGH)** | Phase E | `GpsController.ingestWebhook` signs/verifies `JSON.stringify(body)` instead of exact raw request bytes (`req.rawBody`) and lacks replay-window timestamp validation. | `apps/api/src/main.ts`, `apps/api/src/gps/gps.controller.ts`, `apps/api/src/gps/gps.service.ts` |
| **P1 (HIGH)** | Phase F | `DocumentsService` only saves metadata; lacks S3/MinIO upload/download, presigned/streaming endpoints, magic-byte validation, and AV scan hook. | `apps/api/src/documents/*`, `apps/api/src/storage/*` |
| **P2 (MEDIUM)** | Phase G | Auth lacks "logout from all sessions" endpoint (`POST /auth/logout-all`) and live DB integration verification. | `apps/api/src/auth/*` |
| **P2 (MEDIUM)** | Phase H | `AiAssistantService` uses keyword matching instead of configurable LLM provider tool-calling with explicit `UNAVAILABLE_DATA` / `DATABASE_RECORD` / `ESTIMATE` enforcement. | `apps/api/src/ai/*` |
| **P2 (MEDIUM)** | Phase I–K | Missing PDF report export, SMTP/Mailpit email delivery, notification preferences, Super Admin audited endpoints/UI, and Mobile offline cache/sync queue. | `apps/api/src/{reports,notifications,admin}/*`, `apps/web/*`, `apps/mobile/*` |
| **P2 (MEDIUM)** | Phase L–M | Missing Playwright E2E suite, load/performance tests, and live Docker/Postgres/MinIO/Redis smoke run. | `tests/e2e/*`, `.github/workflows/ci.yml` |
