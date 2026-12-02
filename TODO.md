# FleetOS — Active TODO, Decisions & Known Limitations

## Decisions Requiring User Approval
- [ ] **Local Database & Redis Runtime:** `docker`, `psql`, and `redis-server` were not detected in local `PATH`. Confirm whether you will install/start Docker Desktop for `docker-compose.yml` or provide local/managed PostgreSQL+PostGIS and Redis connection URLs.
- [ ] **Package Installation Outside Sandbox:** Confirm approval to run `npm.cmd install` with network access to install workspace dependencies.
- [ ] **Default Map Provider:** Confirm starting with zero-key `MapLibre + OpenStreetMap` behind `packages/map-core` (with Google Maps / Mapbox adapters ready via env keys).
- [ ] **AI Assistant Provider:** Confirm preferred LLM provider (Google Gemini API, OpenAI, Anthropic, or deterministic structured query fallback for offline local dev).

## Phase 1 Foundation Checklist
- [x] Inspect workspace and local toolchain
- [x] Create architecture, schema, security, and roadmap documentation
- [x] Create root workspace `package.json`, `tsconfig.base.json`, `.gitignore`, `.env.example`, `docker-compose.yml`
- [x] Scaffold `apps/web`, `apps/api`, `apps/mobile`, `packages/shared-types`, `packages/map-core`
- [x] Install dependencies and verify typecheck/build/test
- [x] Initialize Git repository

## Known Limitations (Current)
- Phase 1 foundation complete; Phase 2 (UI Design System & 17-section AppShell) and Phase 3 (Prisma + PostGIS + Auth/RBAC) are next.
- No remote vehicle locking/immobilization commands will be built in v1 by design (requires OEM authorization and safety review).
- No live billing gateway until payment provider and credentials are approved.
