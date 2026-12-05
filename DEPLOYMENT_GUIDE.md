# FleetOS — Deployment Guide

**Current Status:** Local infrastructure templates only (`docker-compose.yml`, `.env.example`). Staging and production CI/CD pipelines are not yet implemented.

---

## 1. Environment Separation

- **Local Development:** Local Node.js + Docker Compose (`postgis/postgis:16-3.4`, `redis:7-alpine`, `axllent/mailpit`, `minio/minio`).
- **Testing:** Isolated test PostgreSQL + PostGIS database and Redis instance for Supertest integration & tenant isolation suites.
- **Staging:** Managed PostgreSQL + PostGIS, Managed Redis, private S3 bucket, staging domain with TLS, controlled GPS simulator toggle.
- **Production:** Separate cloud accounts/databases, strict KMS secret injection, automated PITR database backups, WAF + TLS, GPS simulator disabled.

## 2. Local Prerequisites & Observed Gaps

- **Installed locally:** `node v26.13.0`, `npm.cmd 11.20.0`, `git 2.56.0`.
- **Missing locally:** `docker`, `psql`, and `redis-server` are not present in `PATH`. Docker Desktop (or native PostgreSQL 16 + PostGIS 3.4 and Redis 7) must be installed/started before running database migrations in Phase 2/3.

## 3. Target Cloud Stack

- **Web (`apps/web`):** Vercel or containerized Node SSR runtime.
- **API & BullMQ Workers (`apps/api`):** Render / Cloud Run / Kubernetes (multi-stage non-root Docker build).
- **Database:** Managed PostgreSQL 16 + PostGIS 3.4 with encrypted volumes and daily verified restore drills.
- **Redis & Object Storage:** Managed Redis 7 + private S3/R2 bucket (no public ACLs).
- **Mobile (`apps/mobile`):** Expo EAS Build pipelines for Android (`AAB`/`APK`) and iOS (`IPA`).
