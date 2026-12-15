# FleetOS — Deployment Guide

**Last Reconciled:** 2026-12-15

## 1. Environments

- **Local Development:** Local Node.js + [docker-compose.yml](./docker-compose.yml) (`postgis/postgis:16-3.4`, `redis:7-alpine`, `axllent/mailpit`, `minio/minio`, all ports bound strictly to `127.0.0.1:` loopback).
- **CI / Testing:** Automated via [.github/workflows/ci.yml](./.github/workflows/ci.yml) using ephemeral credentials, `postgis/postgis:16-3.4`, and `redis:7-alpine` running `prisma validate`, `prisma migrate deploy`, `prisma:seed`, `typecheck`, `lint`, `build`, `npm test`, `FLEETOS_SMOKE_LOCAL_TILES=true npm run smoke:maplibre`, dual-role provisioning (`infra/scripts/provision-db-roles.sh`), and the live 26-table RLS/PostGIS/Redis integration gate (`>= 17` specs, `0` skipped/failed).
- **Staging & Production:** Multi-stage non-root Dockerfiles at [apps/api/Dockerfile](./apps/api/Dockerfile) and [apps/web/Dockerfile](./apps/web/Dockerfile), paired with managed PostgreSQL 16 + PostGIS 3.4 (distinct `DATABASE_URL` for `fleetos_app` and `AUTH_DATABASE_URL` for `fleetos_auth`), managed Redis 7 (`QUEUE_DRIVER=bullmq`, optional `ENABLE_QUEUE_WORKERS=true|false` for combined vs `api_only` deployments), explicit `CORS_ORIGIN` (no `*` with credentials in production), private S3/R2 bucket (Phase F), and Expo EAS Build pipelines for Android/iOS (Phase J).

## 2. Database Backup & Recovery Runbook

- **Create checksummed backup:**
  ```bash
  DATABASE_URL="postgresql://..." BACKUP_DIR=./backups ./infra/scripts/backup-postgres.sh
  ```
- **Verify restoration into an isolated staging/test database (never blindly target production):**
  ```bash
  TARGET_DATABASE_URL="postgresql://..." CONFIRM_RESTORE=YES_RESTORE_TARGET_DB ./infra/scripts/restore-postgres.sh ./backups/fleetos_<timestamp>.dump
  ```

## 3. Local Runtime Note

- Verified locally on Windows: `node v26.13.0`, `npm.cmd 11.20.0`, `git 2.56.0`.
- `docker`, `psql`, and `redis-server` are not installed in the local host `PATH`; install/start Docker Desktop before running `docker compose up -d` and local database migrations.
