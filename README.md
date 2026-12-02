# FleetOS — Commercial Fleet Management SaaS Platform

FleetOS is a multi-tenant, security-first fleet management platform spanning Web (Next.js), Backend API & WebSockets (NestJS + PostgreSQL/PostGIS + Redis/BullMQ), and Mobile (React Native / Expo).

## Status

Currently in **Phase 1 — Project Foundation**. See [PROJECT_PLAN.md](./PROJECT_PLAN.md) and [TODO.md](./TODO.md) for current milestones.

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
