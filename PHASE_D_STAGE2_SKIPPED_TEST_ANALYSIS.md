# FleetOS — Phase D Stage 2 Skipped-Test Analysis

**Report Date:** 2026-12-21  
**Local Host Constraint (`B-12` `ACCEPTED_RISK`):** `docker`, `psql`, `redis-server`, and `minio` are **not installed** on the Windows workstation (`Get-Command` returned empty). Consequently, all `27` live-infrastructure integration tests skip locally when `RUN_DB_INTEGRATION_TESTS` / `RUN_REDIS_INTEGRATION_TESTS` / `RUN_STORAGE_INTEGRATION_TESTS` are unset.

> [!IMPORTANT]
> Skipped tests are **never** counted as passed locally. Every one of these `27` tests executed and **passed** against real containers (`postgis/postgis:16-3.4`, `redis:7-alpine`, `chainguard/minio`) in **GitHub Actions CI Run `#46`** (`50646048166` on `72832d5613004afafcdcf74570fd6d2e889d6f91`) and **Run `#47`** (`50658901422` on `3d6f1a79e37101409cc28a2c68070726b971530a`: `total=27 passed=27 failed=0 skipped=0 todo=0`).

## Complete Inventory of All 27 Locally Skipped Tests

| # | Spec File | Test Case (Verbatim) | Required Infrastructure | Still Relevant? | Local Result | CI Runs `#46` / `#47` Result |
|---:|---|---|---|---|---|---|
| 1 | `distributed-throttle-redis.integration.spec.ts` | shares atomic Redis rate limits across two independent NestJS HTTP instances, resets after TTL, and sets non-immortal TTLs | Redis 7 | Yes | Skipped | **Passed (`3/3` file)** |
| 2 | `distributed-throttle-redis.integration.spec.ts` | blocks trailing-slash and spoofed X-Forwarded-For bypasses on sensitive auth routes across instances | Redis 7 | Yes | Skipped | **Passed (`3/3` file)** |
| 3 | `distributed-throttle-redis.integration.spec.ts` | enforces independent shared per-user and per-tenant quotas across instances and fails closed (503) on auth outage without leaking Redis details | Redis 7 | Yes | Skipped | **Passed (`3/3` file)** |
| 4 | `object-storage-minio.integration.spec.ts` | verifies bucket readiness, full upload -> presigned retrieval -> delete, missing object, unauthorized/cross-tenant denial, invalid/oversized payloads, outage, and orphan rollback on real MinIO | MinIO / S3 | Yes | Skipped | **Passed (`2/2` file)** |
| 5 | `object-storage-minio.integration.spec.ts` | F-01: persists Document metadata in real PostgreSQL (fleetos_app RLS) paired with live MinIO object upload, presigned GET & delete | PostgreSQL + MinIO | Yes | Skipped | **Passed (`2/2` file)** |
| 6 | `phase-e-fleet-ops.integration.spec.ts` | E-01 to E-08: executes full multi-tenant fleet lifecycle & verifies exact DB dashboard aggregations | PostgreSQL 16 + PostGIS 3.4 | Yes | Skipped | **Passed (`1/1` file)** |
| 7 | `phase-fghi-rls.integration.spec.ts` | enforces FORCE ROW LEVEL SECURITY, missing-GUC fail-closed, and cross-tenant CRUD denial across all 3 new tables | PostgreSQL 16 + PostGIS 3.4 | Yes | Skipped | **Passed (`1/1` file)** |
| 8 | `phase-g-auth.integration.spec.ts` | executes register -> login -> list sessions -> refresh rotation -> reuse detection -> logout-all on real PostgreSQL dual roles | PostgreSQL 16 + PostGIS 3.4 | Yes | Skipped | **Passed (`1/1` file)** |
| 9 | `phase-i-reports.integration.spec.ts` | reconciles COST_PER_KM, DRIVER_SAFETY, FLEET_UTILIZATION, FUEL_EXPENSES & MAINTENANCE_EXPENSES against real DB rows and isolates tenants | PostgreSQL 16 + PostGIS 3.4 | Yes | Skipped | **Passed (`1/1` file)** |
| 10 | `postgis-spatial.integration.spec.ts` | provisions PostGIS extension, SRID 4326 spatial columns, auto-sync triggers, and all 5 GiST spatial indexes | PostgreSQL 16 + PostGIS 3.4 | Yes | Skipped | **Passed (`3/3` file)** |
| 11 | `postgis-spatial.integration.spec.ts` | enforces tenant isolation across PostGIS viewport, geodesic radius, and paginated route playback queries as fleetos_app | PostgreSQL 16 + PostGIS 3.4 | Yes | Skipped | **Passed (`3/3` file)** |
| 12 | `postgis-spatial.integration.spec.ts` | validates PostGIS polygon/circle geofence storage, spatial vehicle classification, update triggers, and ENTER/EXIT state transitions | PostgreSQL 16 + PostGIS 3.4 | Yes | Skipped | **Passed (`3/3` file)** |
| 13 | `queue-redis.integration.spec.ts` | enforces queue status tenant-scoping, connects Socket.IO Redis adapter, and falls back reliably on unreachable Redis | Redis 7 | Yes | Skipped | **Passed (`3/3` file)** |
| 14 | `queue-redis.integration.spec.ts` | enqueues a tenant-scoped telemetry batch to BullMQ and processes it end-to-end via Worker | Redis 7 | Yes | Skipped | **Passed (`3/3` file)** |
| 15 | `queue-redis.integration.spec.ts` | D1-AUDIT-01: tracks real BullMQ worker lifecycle transitions against live Redis in HealthService & HealthController | Redis 7 | Yes | Skipped | **Passed (`3/3` file)** |
| 16 | `telemetry-pipeline-e2e.integration.spec.ts` | ingests webhook asynchronously through BullMQ + Worker -> PostgreSQL/PostGIS with strict tenant & role scoping | PG + PostGIS + Redis | Yes | Skipped | **Passed (`4/4` file)** |
| 17 | `telemetry-pipeline-e2e.integration.spec.ts` | ST1-01: tolerates concurrent duplicate telemetry packets in real PostgreSQL without SQLSTATE 25P02 TX abort | PG + PostGIS + Redis | Yes | Skipped | **Passed (`4/4` file)** |
| 18 | `telemetry-pipeline-e2e.integration.spec.ts` | ST1-03/ST1-04/ST1-06: retries via BullMQ until exhaustion, drains DLQ on shutdown, rolls back on queue outage, and prevents concurrent duplicate replays | PG + PostGIS + Redis | Yes | Skipped | **Passed (`4/4` file)** |
| 19 | `telemetry-pipeline-e2e.integration.spec.ts` | ST1-05: rolls back offline device transition when alert creation fails and succeeds atomically on retry | PG + PostGIS + Redis | Yes | Skipped | **Passed (`4/4` file)** |
| 20 | `tenant-rls.integration.spec.ts` | verifies fleetos_app, fleetos_auth & fleetos_auth_definer least-privilege separation and FORCE RLS on all 26 tables | PG + PostGIS (dual-role) | Yes | Skipped | **Passed (`8/8` file)** |
| 21 | `tenant-rls.integration.spec.ts` | fails closed on missing or invalid/malformed tenant context across all 26 tables | PG + PostGIS (dual-role) | Yes | Skipped | **Passed (`8/8` file)** |
| 22 | `tenant-rls.integration.spec.ts` | isolates Tenant A reads, updates, and deletes from Tenant B across all 26 tables | PG + PostGIS (dual-role) | Yes | Skipped | **Passed (`8/8` file)** |
| 23 | `tenant-rls.integration.spec.ts` | blocks cross-tenant INSERT (WITH CHECK) across all 26 tables while scoped to Tenant A | PG + PostGIS (dual-role) | Yes | Skipped | **Passed (`8/8` file)** |
| 24 | `tenant-rls.integration.spec.ts` | resets tenant GUC on commit so single-connection pooling never leaks across requests | PG + PostGIS (dual-role) | Yes | Skipped | **Passed (`8/8` file)** |
| 25 | `tenant-rls.integration.spec.ts` | rejects GUC spoofing, SET ROLE impersonation, unauthorized SECURITY DEFINER calls, and fleetos_app execution | PG + PostGIS (dual-role) | Yes | Skipped | **Passed (`8/8` file)** |
| 26 | `tenant-rls.integration.spec.ts` | enforces real PostgreSQL webhook_receipts atomic commit/rollback, replay rejection, and vehicle association checks under dual roles | PG + PostGIS (dual-role) | Yes | Skipped | **Passed (`8/8` file)** |
| 27 | `tenant-rls.integration.spec.ts` | executes D-03 offline device sweeper, D-07 expired webhook receipt reaper, and Stage 1 DLQ replay safely under dual PostgreSQL roles *(incl. `fn_gps_resolve_tcp_device_by_imei` `42501` deny check)* | PG + PostGIS (dual-role) | Yes | Skipped | **Passed (`8/8` file)** |

## Risk & Resolution
- **Local-only risk:** DB/RLS/Redis/MinIO regressions are caught on CI push rather than before local commit (as demonstrated when Run `#45` caught `42501` on `gps_devices` before `72832d5` resolved it and passed Runs `#46` & `#47`).
- **Resolution:** Install Docker Desktop on the developer workstation if pre-push local live execution is desired; keep GitHub Actions CI Step `14` mandatory (`failed=0`, `skipped=0`, `todo=0`) on every push.
