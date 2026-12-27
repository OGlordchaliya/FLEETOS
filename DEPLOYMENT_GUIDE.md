# FleetOS — Deployment Guide

**Last Reconciled:** 2026-12-27 *(See [CREDENTIAL_CONFIGURATION_AUDIT.md](./CREDENTIAL_CONFIGURATION_AUDIT.md), [CONTAINER_SECURITY_REPORT.md](./CONTAINER_SECURITY_REPORT.md), [PHASE_D_SECURITY_VERIFICATION.md](./PHASE_D_SECURITY_VERIFICATION.md), and [CI_CD_EVIDENCE_RECONCILIATION_REPORT.md](./CI_CD_EVIDENCE_RECONCILIATION_REPORT.md))*

## 1. Environments

- **Local Development:** Local Node.js + [docker-compose.yml](./docker-compose.yml) (`postgis/postgis:16-3.4`, `redis:7-alpine`, `axllent/mailpit`, `chainguard/minio:latest`, all ports bound strictly to `127.0.0.1:` loopback).
- **CI / Testing:** Automated via [.github/workflows/ci.yml](./.github/workflows/ci.yml) (7 isolated jobs) using SHA-pinned GitHub Actions, ephemeral credentials, `postgis/postgis:16-3.4`, `redis:7-alpine`, and ephemeral `chainguard/minio:latest` running `prisma validate`, `prisma migrate deploy`, `prisma:seed`, `typecheck`, `lint`, `build`, `npm test`, `FLEETOS_SMOKE_LOCAL_TILES=true npm run smoke:maplibre`, dual-role provisioning (`infra/scripts/provision-db-roles.sh`), the live 29-table RLS/PostGIS/Redis/MinIO integration gate (`>= 27` specs, `0` skipped/failed), non-root pruned API & Web Dockerfile builds + runtime HTTP smoke + `/app` secret-leak check + digest-pinned `aquasec/trivy:0.77.0` scans + strict `ci-dependency-audit.mjs` + `ci-release-gate.mjs`, and the PostgreSQL backup/restore drill (`M-01`).
- **Staging & Production:** Multi-stage non-root pruned Dockerfiles ([apps/api/Dockerfile](./apps/api/Dockerfile), [apps/web/Dockerfile](./apps/web/Dockerfile)) with root [.dockerignore](./.dockerignore), `apk upgrade --no-cache`, and stripped runtime package managers (`npm`/`corepack`/`yarn`); paired with managed PostgreSQL 16 + PostGIS 3.4 (`sslmode=verify-full`, distinct `DATABASE_URL` for `fleetos_app` and `AUTH_DATABASE_URL` for `fleetos_auth`), managed Redis 7 (`rediss://`, `QUEUE_DRIVER=bullmq`, `ENABLE_QUEUE_WORKERS=true|false`), explicit `CORS_ORIGIN`, `KMS_PROVIDER`/`INTEGRATION_ENCRYPTION_KEY_ID` (live cloud KMS `BLOCKED` until provisioned), HTTPS private S3/R2 bucket, live `clamd` (`AV_SCANNER=clamav`), and native `node:tls` (`TCP_INGEST_TLS_{CERT,KEY,CA}_PATH` / `TCP_INGEST_MTLS_REQUIRED`) or L4 TLS/mTLS proxy + private APN/VPN (`TCP_INGEST_TLS_TERMINATED_EXPLICITLY=true`) if `TCP_INGEST_ENABLED=true`.

## 2. MinIO / S3-Compatible Storage & Distributed Rate Limiting (`M-03`, `M-04`)

- **Local MinIO Bucket Initialization:** Start `docker compose up -d minio`, configure `STORAGE_ENDPOINT=http://127.0.0.1:9000`, `STORAGE_BUCKET=fleetos-documents`, `STORAGE_REGION=us-east-1`, `S3_FORCE_PATH_STYLE=true`, `STORAGE_ACCESS_KEY`, and `STORAGE_SECRET_KEY`, and create a **private** bucket (zero anonymous read policy):
  ```bash
  docker exec fleetos-minio mc alias set local http://127.0.0.1:9000 "$STORAGE_ACCESS_KEY" "$STORAGE_SECRET_KEY"
  docker exec fleetos-minio mc mb --ignore-existing local/fleetos-documents
  ```
- **Production S3 / R2:** Set `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_FORCE_PATH_STYLE=false` (for virtual-hosted AWS S3) or `true` (MinIO/R2 path-style). `/api/v1/health/ready` verifies bucket access (`HEAD /<bucket>`) without failing process liveness (`/api/v1/health/live`). Keep `AV_SCANNER=clamav` configured in production; otherwise uploaded files remain fail-closed `QUARANTINED` (`HTTP 403` on download).
- **Distributed Rate Limiting (`M-04`):** Set `REDIS_URL` across all API replicas so `RedisThrottlerStorage` enforces atomic Lua sliding/fixed windows (`INCR` + `PEXPIRE` + `PSETEX`). Configure `TRUST_PROXY` (e.g., `1`) only when behind a trusted reverse proxy so `req.ip` cannot be spoofed. Configure `THROTTLE_AUTH_FAIL_POLICY=closed` (default in `NODE_ENV=production`) so sensitive auth endpoints return `HTTP 503` (zero Redis details leaked) during a Redis outage while general API traffic falls back to bounded local counters.

## 3. Database Backup & Recovery Runbook

- **Create checksummed backup:**
  ```bash
  DATABASE_URL="postgresql://..." BACKUP_DIR=./backups ./infra/scripts/backup-postgres.sh
  ```
- **Verify restoration into an isolated staging/test database (never blindly target production):**
  ```bash
  TARGET_DATABASE_URL="postgresql://..." CONFIRM_RESTORE=YES_RESTORE_TARGET_DB ./infra/scripts/restore-postgres.sh ./backups/fleetos_<timestamp>.dump
  ```

## 4. Local Runtime Note

- Verified locally on Windows: `node v26.13.0`, `npm.cmd 11.20.0`, `git 2.56.0`.
- `docker`, `psql`, and `redis-server` are not installed in the local host `PATH`; install/start Docker Desktop before running `docker compose up -d` and local database migrations.
