# FleetOS — Phase D Stage 2 GitHub Push & CI Report

**Date:** 2026-12-21  
**Repository:** `https://github.com/OGlordchaliya/FLEETOS.git` (`origin/main`)

## 1. Verified Remote Commits & CI History
| Commit SHA | CI Run # / ID | Status | Key Outcome |
|---|---|---|---|
| `6708b7ea9bbe10a74f00524e0dd76db4ba37517a` | `#44` / `50331517917` | **`success` (`20/20`)** | Initial Stage 2 adapters, `sync_cursor_json` migration, `27/27` live specs *(ZIP 14 baseline)*. |
| `bc78f54811dedfba3ab9357abf0fafe322c42901` | `#45` / `50644889620` | `failure` (`Step 14`) | Caught real PG `42501: permission denied for table gps_devices` inside `fn_gps_resolve_tcp_device_by_imei` (`26/27` passed). |
| `72832d5613004afafcdcf74570fd6d2e889d6f91` | `#46` / `50646048166` | **`success` (`20/20`)** | Fixed column-level `SELECT` + `tcp_imei_lookup_auth_definer_select` policy for `NOLOGIN` `fleetos_auth_definer`. `27/27` live specs, `M-01` restore drill `postgis=3.4 rls_tables=29 force_rls=29 roles=10` *(ZIP 15 baseline)*. |
| **`3d6f1a79e37101409cc28a2c68070726b971530a`** | **`#47` / `50658901422`** | **`success` (`20/20`)** | Closure pass (Job `156317042483`, `2026-12-20T17:48:01Z`–`17:51:42Z`): prod non-loopback raw-TCP guard, `GEOTAB` onboarding AAD test, UI protocol note sync, closure reports. `total=27 passed=27 failed=0 skipped=0 todo=0`, `M-01` restore drill `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`. |

## 2. Comprehensive Remediation Commit Scope (`2026-12-21`)
- `sanitizeSamsaraCursor()` (`<= 2048` chars, control-char & non-string rejection) in `apps/api/src/gps/adapters/samsara.adapter.ts` + regression test in `apps/api/test/gps/samsara-adapter.spec.ts`.
- `sanitizeGeotabVersion()` (`<= 64` hex chars only, non-string rejection) in `apps/api/src/gps/adapters/geotab.adapter.ts` + malformed-cursor / `NaN`-row test in `apps/api/test/gps/geotab-adapter.spec.ts`.
- Failed-sync cursor preservation regression test in `apps/api/test/gps/oem-sync-security.spec.ts`.
- Rotate-credentials UI notice sync (`verified webhook telemetry or provider sync`) in `apps/web/src/app/integrations/page.tsx`.
- Documentation reconciliation for verified CI Run `#47` (`50658901422`), exact `3`-advisory `npm audit --omit=dev` analysis (`0` high/critical in `@fleetos/api`), and updated verification totals.
- Pre-existing unrelated unstaged file preserved untouched: `apps/api/tsconfig.build.json`.
- Zero force-pushes, zero secrets, fast-forward push to `origin/main`.
- **Post-push CI Run `#48` (`50739709979`, `c44f26f2e21a2d04c8c04cb0ae4c4e74334ed4df`):** **`completed / success`** (`20/20` steps, `27/27` live specs, `M-01` `postgis=3.4 rls_tables=29 force_rls=29 roles=10`). See [CI_CD_EVIDENCE_RECONCILIATION_REPORT.md](./CI_CD_EVIDENCE_RECONCILIATION_REPORT.md) for the security hardening commit and Run `#49`.
