# FleetOS — Remediation & Completion Roadmap

Ordered strictly per Section 19 execution strategy:

1. **PHASE A — Complete Audit & Baseline Verification** *(Completed)*
2. **PHASE B — Critical Multi-Tenant Security & Fail-Closed RLS** *(Code & CI Integration Suite Implemented; Live DB Run Awaits PostgreSQL/CI)*
   - Removed `COALESCE(...) = ''` fail-open RLS clauses in `20261205000004_harden_fail_closed_rls`, enforced `FORCE ROW LEVEL SECURITY` + `fleetos_app` non-superuser role, added `runInSystemAuthTransaction` strictly for pre-tenant auth/session/invite/webhook lookups, audited `SUPER_ADMIN_TENANT_ACCESS`, and added `apps/api/test/integration/tenant-rls.integration.spec.ts` in CI.
3. **PHASE C — Real MapLibre GL JS Map & PostGIS Spatial Completion** *(Next)*
   - Replace `<svg>` `FleetMapPanel.tsx` with MapLibre GL JS + OSM tiles + clustering + route/geofence overlays + live/stale/offline/simulated markers; add PostGIS `geometry` columns (`Point`, `LineString`, `Geometry`) & GiST indexes + `ST_Contains`/`ST_DWithin` SQL support.
4. **PHASE D — Redis & BullMQ Background Processing**
   - Add `ioredis` + `bullmq` queues/workers for telemetry ingestion, geofencing, alerts, notifications, maintenance/expiry reminders, offline detection, and async report jobs.
5. **PHASE E — GPS Raw-Body Webhook Security & Telemetry Hardening**
   - Verify HMAC signatures on raw request bytes (`rawBody`), enforce timestamp replay window, and complete scheduled offline detection.
6. **PHASE F — Private Object Storage (MinIO / S3)**
   - Implement real file upload/download, magic-byte validation, AV scan interface, and abandoned upload cleanup.
7. **PHASE G — Auth & Account Security Completion**
   - Add `POST /auth/logout-all`, session listing/revocation UI, and live DB auth integration tests.
8. **PHASE H — Configurable LLM AI Fleet Assistant**
   - Add configurable LLM tool-calling orchestrator alongside deterministic fallbacks with strict `DATABASE_RECORD` / `ESTIMATE` / `UNAVAILABLE_DATA` guarantees.
9. **PHASE I — Web Application Completion & PDF Reports**
   - Add PDF export, complete vehicle/driver detail drawers, document upload/download UI, and Super Admin console.
10. **PHASE J — Mobile Application Completion (Offline Cache & Sync Queue)**
    - Add cached read-only storage, pending action queue, conflict/retry UI, and notifications.
11. **PHASE K — Notifications, Email Delivery (Mailpit/SMTP) & Super Admin Console**
12. **PHASE L — Comprehensive Integration, Security, Playwright E2E & Performance Tests**
13. **PHASE M — Deployment & Production Readiness Verification**
