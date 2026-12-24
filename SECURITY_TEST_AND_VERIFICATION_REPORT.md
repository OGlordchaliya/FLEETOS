# FleetOS — Security Test & Verification Report

**Report Date:** 2026-12-24  
**Local Host Environment:** Windows, Node.js `v26.13.0` (`npm.cmd`); Docker/`psql`/`redis-server`/`minio`/`clamd` unavailable locally (`B-12` `ACCEPTED_RISK`).  
**Latest Verified Live CI:** **Run `#54` (`51636871026`, `61aba79`)** — `5/7` isolated jobs `completed/success` (`app-verify` `27/27` live specs + `M-01`, API & Web Docker HTTP boot, Trivy `0/0` API & Web); `dependency-audit` & `release-gate` `completed/failure` (`BLOCKED` on `AUDIT-NEW-31`).

---

## 1. Local Execution Results (`task-7107`, Post-Remediation)

| Check / Suite | Exact Command / Task | Exit | Passed | Failed | Skipped | Notes |
|---|---|---:|---:|---:|---:|---|
| **Prisma Validate** | `prisma validate` (`task-7107`) | `0` | PASS | `0` | `0` | Placeholder `DATABASE_URL` |
| **TypeScript Typecheck** | `npm.cmd run typecheck` (`task-7107`) | `0` | `5/5` workspaces | `0` | `0` | `api`, `mobile`, `web`, `map-core`, `shared-types` |
| **ESLint** | `npm.cmd run lint` (`task-7107`) | `0` | `0` warnings/errors | `0` | `0` | Note: `next lint` deprecated in Next 16 |
| **Production Builds** | `npm.cmd run build` (`task-7107`) | `0` | `4/4` buildable | `0` | `0` | `nest build`, `next build` (`15.5.31`, **`25/25` routes**, `postcss@8.5.35`), `map-core`, `shared-types` |
| **API Live Boot Probe** | `node apps/api/dist/main.js` (`task-7103`) | `0` | `/health/live` `200` | `0` | `0` | Also verified fail-closed `/health/ready` `503` without DB (`AUDIT-NEW-30`) |
| **`next start` Local Smoke** | `node node_modules/next/dist/bin/next start apps/web -p 3199` | `0` | `HTTP 200` (`7,125` B) | `0` | `0` | Confirms zero `npm`/dev runtime dependency |
| **`@fleetos/api` Unit & Security (`vitest 5.1.2`)** | `npm.cmd test` (`task-7107`) | `0` | `36` files / **`164` tests** | `0` | `10` files / **`27` tests** | Includes `ci-policy-gates.spec.ts` (`3/3`), `auth.service.spec.ts` (`7/7`), `oem-sync-security.spec.ts` (`5/5`) |
| **`@fleetos/mobile` Unit & Auth (`vitest 5.1.2`)** | `npm.cmd test` (`task-7107`) | `0` | `1` file / **`3` tests** | `0` | `0` | `test/mobile-auth.spec.tsx` (`3/3`, `1.88s`) |
| **`@fleetos/web` Component & Unit (`vitest 5.1.2`, `jsdom@29.1.1`)** | `npm.cmd test` (`task-7107`) | `0` | `8` files / **`34` tests** | `0` | `0` | Verified under patched `jsdom@29.1.1` / `parse5@8.1.1` (`14.12s`) |
| **`@fleetos/map-core` Unit (`vitest 5.1.2`)** | `npm.cmd test` (`task-7107`) | `0` | `1` file / **`3` tests** | `0` | `0` | `215ms` |
| **Combined Monorepo Total** | `task-7107` | **`0`** | **`46` files / `204` tests** | **`0`** | **`10` files / `27` tests** | Skipped tests NEVER counted as passed locally |

### New / Expanded Security Regression Tests Verified (`2026-12-21` & `2026-12-24`)
- `test/security/ci-policy-gates.spec.ts` (**`3/3`**): Enforces critical blocking, unapproved prod high blocking (`tar`/`image-size`), valid Project Owner exception acceptance with future expiry, expired exception rejection, and explicit `BLOCKED` Trivy propagation into `release-gate`.
- `test/security/auth.service.spec.ts` (**`7/7`**): `AUDIT-NEW-25` concurrent refresh race atomic `updateMany`, `AUDIT-NEW-26` suspended org deny, `AUDIT-NEW-27` atomic `requestPasswordReset` user lock + prior token invalidation.
- `apps/web/test/AuthContextSync.spec.tsx` (**`2/2`**) & `apps/web/test/ReportsPage.spec.tsx` (**`3/3`**): `AUDIT-NEW-02` single-flight `/auth/refresh` mutex + removal of duplicate export refresh call.
- `apps/mobile/test/mobile-auth.spec.tsx` (**`3/3`**): `AUDIT-NEW-03` mobile concurrent/staggered `/auth/refresh` single-flight mutex, network timeout/error handling, and `MobileAuthProvider.hydrate()` token persistence.
- `test/gps/oem-sync-security.spec.ts` (**`5/5`**): SSRF URL blocks + `redirect: 'error'` + `AUDIT-NEW-28` DNS rebinding check (`169.254.169.254`, `100.64/10`, `::ffff:`, NAT64) + real loopback socket `302` redirect block.
- `test/security/encryption.service.spec.ts` (**`6/6`**): `v2:<keyId>:` 3-key rotation chain, `v1` backward-compat, wrong-AAD/unknown-keyId reject, `KMS_KEY_ID` + fail-closed `KMS_PROVIDER=aws_kms`.
- `test/fleet/documents-storage-av.spec.ts` (**`6/6`**) & `test/health.service.spec.ts` (**`7/7`**): `ClamAvTcpScanner` loopback `clamd` + `503` degraded readiness.
- `test/gps/teltonika-tcp-gateway.spec.ts` (**`8/8`**): pre-auth `handshakeTimeoutMs` (`10s`) + prod non-loopback guard + durability tests.
- Preserved Phase D Stage 2 regressions: `samsara-adapter.spec.ts` (`6/6`), `geotab-adapter.spec.ts` (`5/5`), `protocol-ingestion.spec.ts` (`5/5`), `integration-onboarding.spec.ts` (`6/6`), `IntegrationsPage.spec.tsx` (`6/6`).

### Live `npm audit` & Policy Script Results (`task-7046` & `task-7081`, `2026-12-24`)
- **Production (`--omit=dev`):** `critical: 0`, `high: 2` (`tar@7.5.24`, `image-size@1.2.1` — `@fleetos/mobile`), `moderate: 19`, `total: 21` (**`BLOCKED` exit `1` in `ci-dependency-audit.mjs` until remediated or owner-approved**).
- **Per-Workspace Prod:** `@fleetos/api` (`0 crit / 0 high / 3 mod`), `@fleetos/web` (`0/0/0`), `@fleetos/shared-types` (`0/0/0`), `@fleetos/map-core` (`0/0/0`), `@fleetos/mobile` (`0 crit / 2 high / 17 mod`).
- **Full (incl. dev):** `critical: 0`, `high: 2` (**`devOnlyHighOrCrit: 0`** after upgrading `jsdom@^29.1.1` / `parse5@8.1.1`), `moderate: 20`, `total: 22`.

---

## 2. Classification of All 27 Locally Skipped Tests

Every locally skipped test resides inside `apps/api/test/integration/*.integration.spec.ts` (detailed line-by-line in [PHASE_D_STAGE2_SKIPPED_TEST_ANALYSIS.md](./PHASE_D_STAGE2_SKIPPED_TEST_ANALYSIS.md)), and **all `27/27` passed (`0` failed, `0` skipped, `0` todo)** in **CI Runs `#51` (`51608110313`, `ce32096`) and `#52` (`51626354389`, `97f1f6d`)**:
- **Requires Docker/Redis infrastructure (`6` tests — executable in CI):** `distributed-throttle-redis.integration.spec.ts` (`3`), `queue-redis.integration.spec.ts` (`3`).
- **Requires Docker/MinIO S3 (+ PG) infrastructure (`2` tests — executable in CI):** `object-storage-minio.integration.spec.ts` (`2`).
- **Requires PostgreSQL 16 + PostGIS 3.4 (+ Redis) infrastructure (`19` tests — executable in CI):** `phase-e-fleet-ops.integration.spec.ts` (`1`), `phase-fghi-rls.integration.spec.ts` (`1`), `phase-g-auth.integration.spec.ts` (`1` — includes live PG concurrent `requestPasswordReset` + `/auth/refresh` race tests verified in Run `#52`), `phase-i-reports.integration.spec.ts` (`1`), `postgis-spatial.integration.spec.ts` (`3`), `telemetry-pipeline-e2e.integration.spec.ts` (`4`), `tenant-rls.integration.spec.ts` (`8`).
- **Still Requiring External Credentials / Hardware / Provisioning Outside CI (not runnable anywhere yet):** Live `clamd` EICAR test (`F-05`), live Cloud KMS rotation (`AUDIT-NEW-23`), live Samsara/MyGeotab sandboxes (`D-04`/`D-05`), physical GPS hardware bench (`D-06`), external OWASP pentest (`M-05`), Playwright/load/a11y (`L-01`–`L-05`), and staging rollout (`M-06`).

---

## 3. Live GitHub Actions Run `#54` Verification (`51636871026` on `61aba79`)

| Job | Job ID | Outcome | Verified Evidence |
|---|---|---|---|
| `app-verify` | `159609627425` | `success` | **`total=27 passed=27 failed=0 skipped=0 todo=0`**, `M-01` restore `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10` |
| `build-api-image` | `159609628109` | `success` | Real API Docker image built & booted; live `/health/live` `200` + `/health/ready` `503` verified (`AUDIT-NEW-30`) |
| `build-web-image` | `159609627803` | `success` | Real Web Docker image built & booted; live `GET /` `200` verified |
| `trivy-api` | `159610146453` | `success` | `aquasec/trivy:0.77.0`: `PASS: critical=0(fixable=0), high=0(fixable=0)` |
| `trivy-web` | `159610490834` | `success` | `aquasec/trivy:0.77.0`: `PASS: critical=0(fixable=0), high=0(fixable=0)` |
| `dependency-audit` | `159609627918` | `failure` *(Policy Block)* | Intentionally `BLOCKED` on unapproved prod high `@fleetos/mobile` `tar@<=8.0.1` & `image-size@0.6.3 - 2.0.2` (`AUDIT-NEW-31`) |
| `release-gate` | `159611291242` | `failure` *(Policy Block)* | Intentionally `BLOCKED` (`dependency-audit` failed); uploaded all **6** artifacts (`release-gate-decision`, `dependency-audit-reports`, `trivy-api-reports`, `trivy-web-reports`, `fleetos-api-image`, `fleetos-web-image`) |
