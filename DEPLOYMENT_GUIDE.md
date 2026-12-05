# FleetOS — Deployment Guide

## 1. Environments

- **Local Development:** Local Node.js + [docker-compose.yml](./docker-compose.yml) (`postgis/postgis:16-3.4`, `redis:7-alpine`, `axllent/mailpit`, `minio/minio`).
- **CI / Testing:** Automated via [.github/workflows/ci.yml](./.github/workflows/ci.yml) using a live `postgis/postgis:16-3.4` container running `prisma migrate deploy`, `prisma:seed`, `typecheck`, `lint`, `build`, and `npm test`.
- **Staging & Production:** Multi-stage non-root Dockerfiles at [apps/api/Dockerfile](./apps/api/Dockerfile) and [apps/web/Dockerfile](./apps/web/Dockerfile), paired with managed PostgreSQL 16 + PostGIS 3.4, managed Redis 7, private S3/R2 bucket, and Expo EAS Build pipelines for Android/iOS.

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
