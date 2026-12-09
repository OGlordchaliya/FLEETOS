# FleetOS — Commercial Fleet Management SaaS Platform

FleetOS is a multi-tenant, security-first fleet management platform spanning Web (Next.js), Backend API & WebSockets (NestJS + PostgreSQL/PostGIS + Redis/BullMQ), and Mobile (React Native / Expo).

## Status

- **Completed & Verified Phases:** **Phase A** (Foundation & Auth/RBAC Baseline), **Phase B** (Fail-Closed 25-Table PostgreSQL RLS, Dual-Role `fleetos_app` / `fleetos_auth`, Raw-Body HMAC Webhooks — CI Run `47751458291`), **Phase C** (MapLibre GL JS, PostGIS `SRID 4326` + `GiST` Spatial Queries & Geofencing, Live Tracking WS Lifecycle, Strict WS Org Validation, Bounded LRU Cache Retention, 18-Check Browser Smoke `C-01`–`C-21` — CI Run `48230297702`), and **Phase D Stage 1** (Redis/BullMQ Queue Foundation, 26-Table RLS `telemetry_dead_letters`, `D-03`/`D-07` Sweepers & `RedisIoAdapter` — CI Run `48241060281` on `544c264`).
- **Next Gate:** **Phase D Stage 2+** (Hardware Protocol Parsers & Commercial OEM Adapters `D-04`–`D-06`) remains unstarted pending finalized hardware documentation, external credentials, and explicit Project Owner approval. See [PHASE_D_STAGE1_REPORT.md](./PHASE_D_STAGE1_REPORT.md), [PROJECT_STATUS.md](./PROJECT_STATUS.md), [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md), and [TESTING_AND_VERIFICATION_REPORT.md](./TESTING_AND_VERIFICATION_REPORT.md).

## Verification Commands

- `npm run typecheck` — TypeScript check across all 5 workspaces (`api`, `web`, `mobile`, `map-core`, `shared-types`)
- `npm run lint` — ESLint across `@fleetos/api` and `@fleetos/web`
- `npm run build` — Production builds (includes `sync:maplibre-worker` before `next build`)
- `npm test` — Workspace Vitest suites (note PostgreSQL/PostGIS RLS integration specs execute with `RUN_DB_INTEGRATION_TESTS=true` in CI `postgis/postgis:16-3.4`)
- `npm run smoke:maplibre` — Reproducible real headless Chromium/Edge MapLibre WebGL smoke test against production `next start` (`FLEETOS_SMOKE_LOCAL_TILES=true` for offline/CI runs)

## Repository Structure

```text
fleetos/
├── apps/
│   ├── web/            # Next.js (App Router, TypeScript, Tailwind CSS)
│   ├── api/            # NestJS (REST v1, WebSockets, Prisma, BullMQ)
│   └── mobile/         # React Native + Expo (Android & iOS)
├── packages/
│   ├── shared-types/   # Shared DTOs, enums, telemetry schemas, permissions
│   ├── map-core/       # Provider-independent map & geometry abstractions
│   └── config/         # Shared ESLint, Prettier, and TypeScript configs
├── infra/
│   └── docker/         # Postgres+PostGIS init scripts & local infra configs
├── docs/               # Supplemental guides and ADR records
├── docker-compose.yml  # Local Postgres+PostGIS, Redis, and MinIO/Mailpit
└── .env.example        # Environment variable template (no real secrets)
```

## Documentation Index

- [PROJECT_PLAN.md](./PROJECT_PLAN.md) — Phased development roadmap & milestones
- [ARCHITECTURE.md](./ARCHITECTURE.md) — System architecture, GPS engine, multi-tenancy, and AI safety design
- [DATABASE_SCHEMA.md](./DATABASE_SCHEMA.md) — Normalized PostgreSQL + PostGIS schema & tenant isolation
- [API_DOCUMENTATION.md](./API_DOCUMENTATION.md) — REST v1, WebSocket contracts & OpenAPI strategy
- [SECURITY.md](./SECURITY.md) — Threat model, defense-in-depth controls, and residual risks
- [GPS_INTEGRATION.md](./GPS_INTEGRATION.md) — Provider-independent telemetry adapter & 10-step onboarding
- [DEPLOYMENT.md](./DEPLOYMENT.md) — Local, staging, and production deployment & backup recovery
- [TESTING.md](./TESTING.md) — Unit, integration, tenant-isolation, E2E, and security testing
- [CHANGELOG.md](./CHANGELOG.md) — Versioned change history
- [TODO.md](./TODO.md) — Tracked tasks, open decisions, and known limitations

## Local Prerequisites

- **Node.js** >= 22 (verified locally: `v26.13.0`)
- **npm** >= 10 (verified locally: `11.20.0`; on Windows PowerShell if script execution is restricted, use `npm.cmd`)
- **Git** >= 2.40 (verified locally: `2.56.0`)
- **Docker Desktop** (or local PostgreSQL 16 + PostGIS 3.4 and Redis 7)
