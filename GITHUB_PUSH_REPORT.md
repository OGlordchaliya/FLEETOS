# FleetOS — GitHub Push & CI Verification Report

**Date:** 2026-12-17  
**Repository:** `https://github.com/OGlordchaliya/FLEETOS.git` (`OGlordchaliya/FLEETOS`)  
**Branch:** `main` (checkpoint preserved at `backup/pre-master-remediation-8c7e52b`)  
**Unchanged Pre-Existing Excluded File:** `apps/api/tsconfig.build.json`

## 1. Commit Chain Pushed in This Remediation Sequence

| Commit SHA | Message | Key Purpose |
|---|---|---|
| `0c38af4` | `feat(remediation): complete M-02/M-03/M-04 hardening and Wave 1-3 foundations` | Wave 1–3 + `M-02`/`M-03`/`M-04` + live MinIO & 2-instance Redis suites |
| `7b7e502` | `fix(ci): use chainguard/minio image after docker hub minio/minio removal` | Replaced 404'd `minio/minio` with `chainguard/minio:latest` |
| `0dd6393` | `chore(ci): emit exact integration failure annotations for diagnostics` | Added Step 14 failure annotations |
| `5bbcbd4` | `chore(ci): surface sanitized Vitest output tail when JSON report missing` | Captured `ERR_IPC_CHANNEL_CLOSED` root cause |
| `3edef7c` | `fix(ci): run integration suites sequentially with forks pool to prevent IPC crashes` | Added `--no-file-parallelism --pool=forks` |
| `0c3ada5` | `chore(ci): run each integration suite independently with per-file crash diagnostics` | Isolated all integration specs & pinpointed 3 root causes |
| `293f742` | `fix(phase-m): fix SigV4 ASCII query sort, Nest DI @Inject(Reflector), and phase-e quota ordering` | Fixed `M-03`, `M-04`, and `E-01`–`E-08` (`24/24` live specs passed!) |
| `98c9126` | `fix(ci): strip Prisma schema param in M-01 backup drill and record 24/24 live CI evidence` | Fixed `psql` `?schema=public` error |
| `f06e9cf` | `chore(ci): capture sanitized M-01 restore drill output on failure` | Diagnosed compound `set -e` behavior |
| `87661ae` | `fix(remediation): close F-01/G-03/I-03/I-04/K-02 live tests, strict M-01 restore, and safe npm audit fixes` | Added `F-01`/`I-03`/`I-04`/`phase-fghi-rls`/`G-03` tests, strict `M-01` subshell, `npm audit fix` |
| `8e2c73e` | `chore(ci): capture MapLibre smoke error output on failure` | Verified **CI Run `#39` (`49883347111`) `completed / success`** |

## 2. Verified Green CI Run (`#39` / `49883347111`)
- **Commit:** `8e2c73eeef3c99e3d9b658730169100017b5fd5d`
- **Job ID:** `153724593494` — **`completed / success`** (`20/20` steps `success`)
- **Live Integration Suite (`Step 14`):** `total=27 passed=27 failed=0 skipped=0 todo=0`
  - `distributed-throttle-redis.integration.spec.ts`: `3 passed, 0 non-passed`
  - `object-storage-minio.integration.spec.ts`: `2 passed, 0 non-passed`
  - `phase-e-fleet-ops.integration.spec.ts`: `1 passed, 0 non-passed`
  - `phase-fghi-rls.integration.spec.ts`: `1 passed, 0 non-passed`
  - `phase-g-auth.integration.spec.ts`: `1 passed, 0 non-passed`
  - `phase-i-reports.integration.spec.ts`: `1 passed, 0 non-passed`
  - `postgis-spatial.integration.spec.ts`: `3 passed, 0 non-passed`
  - `queue-redis.integration.spec.ts`: `3 passed, 0 non-passed`
  - `telemetry-pipeline-e2e.integration.spec.ts`: `4 passed, 0 non-passed`
  - `tenant-rls.integration.spec.ts`: `8 passed, 0 non-passed`
- **Backup & Isolated Restore Drill (`Step 16`):** `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`
- **Warnings Remaining:** Node.js 20 deprecation on `actions/checkout@v4` & `actions/setup-node@v4`; `npm audit --omit=dev --audit-level=high` advisory warning (`3` remaining build/Expo/Next-16 high advisories, `0` critical).
- **Direct Link:** https://github.com/OGlordchaliya/FLEETOS/actions/runs/49883347111
