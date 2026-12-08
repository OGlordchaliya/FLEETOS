# FleetOS — Active TODO, Decisions & Known Limitations

## Decisions Requiring User Approval
- [ ] **Local Database & Redis Runtime:** `docker`, `psql`, and `redis-server` were not detected in local `PATH`. Confirm whether you will install/start Docker Desktop for `docker-compose.yml` or provide local/managed PostgreSQL+PostGIS and Redis connection URLs.
- [ ] **Package Installation Outside Sandbox:** Confirm approval to run `npm.cmd install` with network access to install workspace dependencies.
- [ ] **Default Map Provider:** Confirm starting with zero-key `MapLibre + OpenStreetMap` behind `packages/map-core` (with Google Maps / Mapbox adapters ready via env keys).
- [ ] **AI Assistant Provider:** Confirm preferred LLM provider (Google Gemini API, OpenAI, Anthropic, or deterministic structured query fallback for offline local dev).

## Phase Status Summary (Phases A–C Complete; Phase D Pending Approval)
- [x] Phase A — Foundation, Monorepo Setup & Auth/RBAC Security Baseline
- [x] Phase B — Fail-Closed 25-Table PostgreSQL RLS, `fleetos_app`/`fleetos_auth` Separation & Atomic Webhook Security (`47751458291`)
- [x] Phase C — MapLibre GL JS, PostGIS Spatial Infrastructure, Live Tracking WS/Viewport/Cache/Org Remediation & 18-Check Browser Smoke (`C-01`–`C-21`, CI Run `48111215184` — **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**)
- [ ] Phase D — Redis/BullMQ Background Workers & Commercial OEM GPS Connectors *(Awaiting Explicit Project Owner Approval)*

## Known Limitations (Current)
- Local Windows dev host lacks Docker/`psql`/`redis-server`; PostgreSQL 16 + PostGIS 3.4 integration specs run against live PostGIS in GitHub Actions CI (`postgis/postgis:16-3.4`).
- No remote vehicle locking/immobilization commands will be built in v1 by design (requires OEM authorization and safety review).
- No live billing gateway, S3/MinIO uploads (Phase F), SMTP mailer (Phase K), or Playwright multi-flow E2E suite (Phase L) yet; permanently tracked in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md).
