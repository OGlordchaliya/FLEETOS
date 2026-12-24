# FleetOS — Security Test & Verification Report

**Report Date:** 2026-12-24  
**Local Host Environment:** Windows, Node.js `v26.13.0` (`npm.cmd`); Docker/`psql`/`redis-server`/`minio`/`clamd` unavailable locally (`B-12` `ACCEPTED_RISK`).

---

## 1. Local Execution Results (`task-6683`, Post-Remediation)

| Check / Suite | Exact Command / Task | Exit | Passed | Failed | Skipped | Notes |
|---|---|---:|---:|---:|---:|---|
| **Prisma Validate** | `prisma validate` (`task-6683`) | `0` | PASS | `0` | `0` | Placeholder `DATABASE_URL` |
| **TypeScript Typecheck** | `npm.cmd run typecheck` (`task-6683`) | `0` | `5/5` workspaces | `0` | `0` | `api`, `mobile`, `web`, `map-core`, `shared-types` |
| **ESLint** | `npm.cmd run lint` (`task-6683`) | `0` | `0` warnings/errors | `0` | `0` | Note: `next lint` deprecated in Next 16 |
| **Production Builds** | `npm.cmd run build` (`task-6683`) | `0` | `4/4` buildable | `0` | `0` | `nest build`, `next build` (`15.5.31`, **`25/25` routes**, `postcss@8.5.35`), `map-core`, `shared-types` |
| **`next start` Local Smoke** | `node node_modules/next/dist/bin/next start apps/web -p 3199` | `0` | `HTTP 200` (`7,125` B) | `0` | `0` | Confirms zero `npm`/dev runtime dependency |
| **`@fleetos/api` Unit & Security (`vitest 5.1.2`)** | `npm.cmd test` (`task-6683`) | `0` | `35` files / **`159` tests** | `0` | `10` files / **`27` tests** | Ran in `58.17s` |
| **`@fleetos/web` Component & Unit (`vitest 5.1.2`)** | `npm.cmd test` (`task-6683`) | `0` | `8` files / **`32` tests** | `0` | `0` | `53.66s` (Vite 8 `oxc.jsx.runtime: 'automatic'`) |
| **`@fleetos/map-core` Unit (`vitest 5.1.2`)** | `npm.cmd test` (`task-6683`) | `0` | `1` file / **`3` tests** | `0` | `0` | `2.10s` |
| **Combined Monorepo Total** | `task-6683` | **`0`** | **`44` files / `194` tests** | **`0`** | **`10` files / `27` tests** | Skipped tests NEVER counted as passed locally |

### New / Expanded Security Regression Tests Verified (`2026-12-21` & `2026-12-24`)
- `test/security/auth.service.spec.ts` (**`6/6`**, `+2`): `AUDIT-NEW-25` concurrent refresh race atomic `updateMany` claim (`revokeAllUserSessions` + `AUTH_REFRESH_REUSE_DETECTED`), `AUDIT-NEW-26` suspended organization refresh rejection (`403`).
- `test/security/encryption.service.spec.ts` (**`6/6`**, `+2`): `v2:<keyId>:` 3-key rotation chain (`v1 -> k2 -> k3`), `v1` backward-compat, wrong-AAD rejection, unknown `keyId` fail-closed, corrupt `v2` auth-tag reject, `KMS_KEY_ID` + fail-closed `KMS_PROVIDER=aws_kms`.
- `test/fleet/documents-storage-av.spec.ts` (**`6/6`**, `+1`): `ClamAvTcpScanner` loopback mock `clamd` (`zPING`/`PONG`, `OK`->`CLEAN`, `FOUND`->`INFECTED`, 8 KB cap, premature close, unreachable fail-closed, invalid port).
- `test/health.service.spec.ts` (**`7/7`**, `+1`): `503` degraded readiness when `AV_SCANNER=clamav` is enabled and daemon is unreachable.
- `test/gps/oem-sync-security.spec.ts` (**`4/4`**, `+1`): SSRF blocks (`100.64.0.1`, `[::ffff:127.0.0.1]`, `2130706433`, `0x7f000001`), plus `redirect: 'error'`.
- `test/gps/teltonika-tcp-gateway.spec.ts` (**`8/8`**, `+1`): pre-auth `handshakeTimeoutMs` disconnects slow unauthenticated socket + prod non-loopback guard + durability tests.
- Preserved Phase D Stage 2 regressions: `samsara-adapter.spec.ts` (`6/6`), `geotab-adapter.spec.ts` (`5/5`), `protocol-ingestion.spec.ts` (`5/5`), `integration-onboarding.spec.ts` (`6/6`), `IntegrationsPage.spec.tsx` (`6/6`).

### Live `npm audit` Results
- **Production (`--omit=dev`):** `critical: 0`, `high: 2` (`tar`, `image-size` — mobile build-time only), `moderate: 31`, `total: 33`.
- **Full (incl. dev):** `critical: 0`, `high: 2`, `moderate: 32`, `total: 34`.

---

## 2. Classification of All 27 Locally Skipped Tests

Every locally skipped test resides inside `apps/api/test/integration/*.integration.spec.ts` (detailed line-by-line in [PHASE_D_STAGE2_SKIPPED_TEST_ANALYSIS.md](./PHASE_D_STAGE2_SKIPPED_TEST_ANALYSIS.md)), and **all `27/27` passed (`0` failed, `0` skipped, `0` todo)** in **CI Runs `#46`, `#47`, `#48`, and `#49`**:
- **Requires Docker/Redis infrastructure (`6` tests — executable in CI):** `distributed-throttle-redis.integration.spec.ts` (`3`), `queue-redis.integration.spec.ts` (`3`).
- **Requires Docker/MinIO S3 (+ PG) infrastructure (`2` tests — executable in CI):** `object-storage-minio.integration.spec.ts` (`2`).
- **Requires PostgreSQL 16 + PostGIS 3.4 (+ Redis) infrastructure (`19` tests — executable in CI):** `phase-e-fleet-ops.integration.spec.ts` (`1`), `phase-fghi-rls.integration.spec.ts` (`1`), `phase-g-auth.integration.spec.ts` (`1` — expanded `2026-12-24` with concurrent `/auth/refresh` race test!), `phase-i-reports.integration.spec.ts` (`1`), `postgis-spatial.integration.spec.ts` (`3`), `telemetry-pipeline-e2e.integration.spec.ts` (`4`), `tenant-rls.integration.spec.ts` (`8`).
- **Still Requiring External Credentials / Hardware / Provisioning Outside CI (not runnable anywhere yet):** Live `clamd` EICAR test (`F-05`), live Cloud KMS rotation (`AUDIT-NEW-23`), live Samsara/MyGeotab sandboxes (`D-04`/`D-05`), physical GPS hardware bench (`D-06`), external OWASP pentest (`M-05`), Playwright/load/a11y (`L-01`–`L-05`), and post-push CI **Run `#50`**.
