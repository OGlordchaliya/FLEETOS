# FleetOS — Phase D Stage 2 CI Verification Report

**Date:** 2026-12-20  
**Repository:** `OGlordchaliya/FLEETOS` (`main`)

## Verified Stage 2 GitHub Actions Run History

| Run # | Run ID | Commit SHA | Conclusion | Steps | Live Integration (`Step 14`) | Notes |
|---:|---|---|---|---|---|---|
| `#43` | `50126028295` | `44eee7642ff914d1f29f9ace83a55604c96e8c6c` | **`success`** | `20/20` | `27 passed / 0 failed / 0 skipped` | Pre-Stage-2 backend remediation baseline. |
| `#44` | `50331517917` | `6708b7ea9bbe10a74f00524e0dd76db4ba37517a` | **`success`** | `20/20` | `27 passed / 0 failed / 0 skipped` | Initial Stage 2 (`D-04`/`D-05`/`D-06` + `20261218000001_phase_d_stage2_sync_cursor` + `seed.ts`). *Reported in ZIP 14.* |
| `#45` | `50644889620` | `bc78f54811dedfba3ab9357abf0fafe322c42901` | `failure` | `13` passed, `1` failed, `3` skipped | `26 passed / 1 failed / 0 skipped` | Caught real PG `42501: permission denied for table gps_devices` inside `fn_gps_resolve_tcp_device_by_imei`. |
| **`#46`** | **`50646048166`** | **`72832d5613004afafcdcf74570fd6d2e889d6f91`** | **`success`** | **`20/20`** | **`27 passed / 0 failed / 0 skipped / 0 todo`** | Fixed via column-level `SELECT` + `tcp_imei_lookup_auth_definer_select` policy for `NOLOGIN` `fleetos_auth_definer`. **Step `15`** (`docker compose config`, API `docker build`, audit) `success`; **Step `16`** (`M-01` restore drill) **`postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`**. |

## CI Warnings Observed (Run `#46` / `50646048166`)
1. `Node.js 20 is deprecated. The following actions target Node.js 20 but are being forced to run on Node.js 24: actions/checkout@v4, actions/setup-node@v4.`
2. `High/critical production advisories reported; inspect report before release.` (`3` high prod advisories tracked in `M-05`: `tar`, `image-size`, `postcss`).

## Post-Closure Commit CI
Any closure-pass commit pushed after `72832d5` (adding the production non-loopback raw-TCP guard, UI protocol note sync, `GEOTAB` onboarding test, and closure reports) is verified live immediately post-push and recorded in the final response.
