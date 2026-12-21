# FleetOS — Phase D Stage 2 CI Verification Report

**Date:** 2026-12-21  
**Repository:** `OGlordchaliya/FLEETOS` (`main`)

## Verified Stage 2 GitHub Actions Run History

| Run # | Run ID | Commit SHA | Conclusion | Steps | Live Integration (`Step 14`) | Notes |
|---:|---|---|---|---|---|---|
| `#43` | `50126028295` | `44eee7642ff914d1f29f9ace83a55604c96e8c6c` | **`success`** | `20/20` | `27 passed / 0 failed / 0 skipped` | Pre-Stage-2 backend remediation baseline. |
| `#44` | `50331517917` | `6708b7ea9bbe10a74f00524e0dd76db4ba37517a` | **`success`** | `20/20` | `27 passed / 0 failed / 0 skipped` | Initial Stage 2 (`D-04`/`D-05`/`D-06` + `20261218000001_phase_d_stage2_sync_cursor` + `seed.ts`). *Reported in ZIP 14.* |
| `#45` | `50644889620` | `bc78f54811dedfba3ab9357abf0fafe322c42901` | `failure` | `13` passed, `1` failed, `3` skipped | `26 passed / 1 failed / 0 skipped` | Caught real PG `42501: permission denied for table gps_devices` inside `fn_gps_resolve_tcp_device_by_imei`. |
| `#46` | `50646048166` | `72832d5613004afafcdcf74570fd6d2e889d6f91` | **`success`** | `20/20` | `27 passed / 0 failed / 0 skipped / 0 todo` | Fixed via column-level `SELECT` + `tcp_imei_lookup_auth_definer_select` policy for `NOLOGIN` `fleetos_auth_definer`. **Step `15`** `success`; **Step `16`** `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`. *(Reported in ZIP 15).* |
| **`#47`** | **`50658901422`** | **`3d6f1a79e37101409cc28a2c68070726b971530a`** | **`success`** | **`20/20`** | **`27 passed / 0 failed / 0 skipped / 0 todo`** | Closure commit (`2026-12-20T17:48:01Z`–`17:51:42Z`, Job `156317042483`): prod non-loopback raw-TCP guard (`TCP_INGEST_TLS_TERMINATED_EXPLICITLY`), `GEOTAB` onboarding AAD test, UI protocol note sync, closure docs. **Step `15`** `success`; **Step `16`** (`M-01` restore drill) **`postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`**. |

### Run `#47` Live Integration Breakdown (Verified via `/check-runs/156317042483/annotations`)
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

## CI Warnings Observed (Run `#47` / `50658901422`)
1. `Node.js 20 is deprecated. The following actions target Node.js 20 but are being forced to run on Node.js 24: actions/checkout@v4, actions/setup-node@v4.`
2. `High/critical production advisories reported; inspect report before release.` (`0` critical, `3` high prod advisories — **`0` in `@fleetos/api`** — `tar@7.5.24`, `image-size@1.2.1`, `postcss@8.4.31`/`8.4.49`; see [PHASE_D_STAGE2_SECURITY_FINAL_REPORT.md](./PHASE_D_STAGE2_SECURITY_FINAL_REPORT.md)).

## Post-Pass Commit CI (`Run #48` Verified — `Run #49` Pending)
- **`#48` (`50739709979`, Job `156571820544`, `c44f26f2e21a2d04c8c04cb0ae4c4e74334ed4df`):** **`completed / success`** (`20/20` steps, `2026-12-21T06:01:58Z`–`06:06:59Z`, `total=27 passed=27 failed=0 skipped=0 todo=0`, `M-01` restore drill `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`).
- **Superseding Report:** See [CI_CD_EVIDENCE_RECONCILIATION_REPORT.md](./CI_CD_EVIDENCE_RECONCILIATION_REPORT.md) for Runs `#39`–`#48` and the new Trivy/SHA-pinned CI Run `#49` verification.
