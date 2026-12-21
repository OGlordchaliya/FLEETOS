# FleetOS — Security Test & Verification Report

**Report Date:** 2026-12-21  
**Local Environment:** Windows, Node.js `v26.13.0` (`npm.cmd`); Docker/`psql`/`redis-server`/`minio`/`clamd` unavailable locally (`B-12` `ACCEPTED_RISK`).

---

## 1. Local Execution Results (`task-6571` + `task-6598`, Post-Remediation)

| Check / Suite | Exact Command / Task | Exit | Passed | Failed | Skipped | Notes |
|---|---|---:|---:|---:|---:|---|
| **Prisma Validate** | `prisma validate` (`task-6571`) | `0` | PASS | `0` | `0` | Placeholder `DATABASE_URL` |
| **TypeScript Typecheck** | `npm.cmd run typecheck` (`task-6571`) + web re-check (`task-6598`) | `0` | `5/5` workspaces | `0` | `0` | `api`, `mobile`, `web`, `map-core`, `shared-types` |
| **ESLint** | `npm.cmd run lint` (`task-6571`) | `0` | `0` warnings/errors | `0` | `0` | Note: `next lint` deprecated in Next 16 |
| **Production Builds** | `npm.cmd run build` (`task-6571`) | `0` | `4/4` buildable | `0` | `0` | `nest build`, `next build` (`15.5.31`, **`25/25` routes**, `postcss@8.5.35`), `map-core`, `shared-types` |
| **`@fleetos/api` Unit & Security (`vitest 5.1.2`)** | `npm.cmd test` (`task-6571`) | `0` | `35` files / **`157` tests** | `0` | `10` files / **`27` tests** | Ran in **`22.60s`** (5× faster than Vitest 3!) |
| **`@fleetos/web` Component & Unit (`vitest 5.1.2`)** | `npm.cmd test --workspace @fleetos/web` (`task-6598`) | `0` | `8` files / **`32` tests** | `0` | `0` | Updated `apps/web/vitest.config.ts` to Vite 8 `oxc.jsx.runtime: 'automatic'` |
| **`@fleetos/map-core` Unit (`vitest 5.1.2`)** | `npm.cmd test` (`task-6571`) | `0` | `1` file / **`3` tests** | `0` | `0` | `506ms` |
| **Combined Monorepo Total** | `task-6571` + `task-6598` | **`0`** | **`44` files / `192` tests** | **`0`** | **`10` files / `27` tests** | Skipped tests NEVER counted as passed locally |

### New / Expanded Security Regression Tests Verified (`2026-12-21`)
- `test/security/encryption.service.spec.ts` (**`6/6`**, `+2`): `v2:<keyId>:` envelope roundtrip, `v1 -> v2` zero-downtime decryption/rotation, `needsRotation()`, wrong-AAD rejection on rotated keys, unknown `keyId` fail-closed, `describeKeyring()` zero key bytes, fail-closed `KMS_PROVIDER=aws_kms`.
- `test/fleet/documents-storage-av.spec.ts` (**`6/6`**, `+1`): `ClamAvTcpScanner` loopback mock `clamd` (`zPING`/`PONG`, `OK`->`CLEAN`, `FOUND`->`INFECTED`, 8 KB response cap->`SCAN_FAILED`, premature close->`SCAN_FAILED`, unreachable daemon fail-closed, invalid `CLAMAV_PORT` rejection).
- `test/health.service.spec.ts` (**`7/7`**, `+1`): `503` degraded readiness when `AV_SCANNER=clamav` is enabled and daemon is unreachable.
- `test/gps/oem-sync-security.spec.ts` (**`4/4`**, `+1`): SSRF blocks on CGNAT `100.64.0.1`, `[::ffff:127.0.0.1]`, decimal `2130706433`, hex `0x7f000001`, plus `redirect: 'error'` on `executeOemJsonRequest`.
- `test/gps/teltonika-tcp-gateway.spec.ts` (**`8/8`**, `+1`): pre-auth `handshakeTimeoutMs` disconnects slow unauthenticated socket; existing prod non-loopback raw-TCP guard + post-durability `ACK=0` intact.
- Preserved Phase D Stage 2 regressions: `samsara-adapter.spec.ts` (`6/6`), `geotab-adapter.spec.ts` (`5/5`), `protocol-ingestion.spec.ts` (`5/5`), `integration-onboarding.spec.ts` (`6/6`), `IntegrationsPage.spec.tsx` (`6/6`).

### Live `npm audit` Results (`2026-12-21`)
- **Production (`--omit=dev`):** `critical: 0`, `high: 2` (`tar`, `image-size` — mobile build-time only), `moderate: 31`, `total: 33` *(down from `35` / `3` high)*.
- **Full (incl. dev):** `critical: 0`, `high: 2`, `moderate: 32`, `total: 34` *(down from `39` / `2` critical / `3` high)*.

---

## 2. Live Infrastructure Tests (Skipped Locally — Verified in CI)
- **All `27` locally skipped integration tests** are listed verbatim in [PHASE_D_STAGE2_SKIPPED_TEST_ANALYSIS.md](./PHASE_D_STAGE2_SKIPPED_TEST_ANALYSIS.md).
- **Latest completed CI verification before push:** **Run `#48` (`50739709979`, `c44f26f2e21a2d04c8c04cb0ae4c4e74334ed4df`, `20/20` green):** `total=27 passed=27 failed=0 skipped=0 todo=0` + `M-01` restore drill `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10`.
- **Not Executed / Blocked:** Live `clamd` EICAR test (`F-05`), live Cloud KMS rotation, live Samsara/MyGeotab sandboxes (`D-04`/`D-05`), physical GPS hardware bench (`D-06`), external OWASP pentest (`M-05`), Playwright E2E / load / a11y (`L-01`–`L-05`), and post-push CI **Run `#49`** (including live `fleetos-web` Docker build & Trivy JSON scan).
