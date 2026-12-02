# FleetOS — Deployment & Operations Guide

> Placeholder runbook initialized in Phase 1. Full Dockerfiles, CI/CD workflows, and tested backup/restore scripts will be completed in Phase 9.

## Local Development Setup

1. Copy `.env.example` to `.env` and fill local development secrets (never commit `.env`).
2. Start infrastructure services:
   ```bash
   docker compose up -d
   ```
3. Install dependencies across workspaces (`npm install` / `npm.cmd install`).
4. Run database migrations and seed data (added in Phase 3).
5. Start development servers (`apps/api` and `apps/web`).

## Target Production Topology

- **Web (`apps/web`):** Vercel or containerized Next.js runtime
- **API & Workers (`apps/api`):** Render / Cloud Run / Kubernetes (NestJS + BullMQ)
- **Database:** Managed PostgreSQL 16 with PostGIS 3.4 & automated PITR backups
- **Cache/Queue:** Managed Redis 7
- **Object Storage:** S3-compatible private bucket (encrypted at rest, presigned URLs)
- **Mobile (`apps/mobile`):** Expo EAS Build pipelines for Android & iOS
