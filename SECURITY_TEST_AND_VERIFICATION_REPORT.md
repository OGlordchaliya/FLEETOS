# FleetOS — Security Test & Verification Report

**Report Date:** 2026-12-29  
**Local Host Environment:** Windows, Node.js `v26.13.0` (`npm.cmd`); Docker/`psql`/`redis-server`/`minio`/`clamd` unavailable locally (`B-12` `ACCEPTED_RISK`).  
**Latest Completed Live CI Baseline:** **Run `#66` (`52573280130`, `bf1b731a2260a8c7463c48449dfe9eb0e39a8af1`, following `ddea8c8` Run `#65`, `5a12617` Run `#64`, & `3fe2032` Run `#63`)** — `5/7` isolated jobs `completed/success` (`app-verify` `162670704536` **`27/27` live specs + `0` errors + `M-01`**, API & Web Docker HTTP boot, Trivy API `162671440517` & Web `162671855190` `PASS: critical=0(fixable=0), high=0(fixable=0)`); `dependency-audit` (`162670704403`) & `release-gate` (`162672640246`, `release-gate-decision` `1,873` B) `completed/failure` (`BLOCKED` strictly on `@fleetos/mobile` `image-size@1.2.1` & `tar@7.5.24`; `node-forge@1.6.0` cleared!). Supported locally by **`task-9159`** (`5/5` typecheck / `0` lint / `4/4` build), **`task-9164`** (**`227` tests passed** / `27` skipped; `@fleetos/api` **`182/209`**, `@fleetos/web` `39/39`, `@fleetos/mobile` `3/3`, `@fleetos/map-core` `3/3`), & **`task-9173`** strict audit (`BLOCKED` exit `1`).

---

## 1. Local Execution Results (`task-9159`, `task-9164`, & `task-9173`, Final Phase D Closure)

| Check / Suite | Exact Command / Task | Exit | Passed | Failed | Skipped | Notes |
|---|---|---:|---:|---:|---:|---|
| **Prisma Validate** | `npm.cmd run prisma:validate --workspace=@fleetos/api` (`task-9159`) | `0` | PASS | `0` | `0` | Ephemeral session `DATABASE_URL` |
| **TypeScript Typecheck** | `npm.cmd run typecheck` (`task-9159`) | `0` | `5/5` workspaces | `0` | `0` | `api`, `mobile`, `web`, `map-core`, `shared-types` |
| **ESLint** | `npm.cmd run lint` (`task-9159`) | `0` | `0` warnings/errors | `0` | `0` | Note: `next lint` deprecated in Next 16 |
| **Production Builds** | `npm.cmd run build` (`task-9159`) | `0` | `4/4` buildable | `0` | `0` | `nest build`, `next build` (`15.5.31`, **`25/25` routes**), `map-core`, `shared-types` |
| **API Live Boot Probe** | `node apps/api/dist/main.js` (`task-7103` & CI `#54`–`#66`) | `0` | `/health/live` `200` | `0` | `0` | Also verified fail-closed `/health/ready` `503` without DB (`AUDIT-NEW-30`) |
| **Edge WebGL & 17-Route UI Audit** | `npm.cmd run smoke:maplibre` (`task-7346`) | `0` | `59/59` tiles + `21/21` routes | `0` | `0` | WebGL 2.0 `ok`, **`overflowPx: 0`**, `0` console/uncaught errors |
| **`@fleetos/api` Unit & Security (`vitest 5.1.2`)** | `npm.cmd test` (`task-9164`) | `0` | `36` files / **`182` tests** | `0` | `10` files / **`27` tests** | Includes `ci-policy-gates.spec.ts` (`10/10`), `tenant-rbac-guards.spec.ts` (`6/6`), `queues-and-sweepers.spec.ts` (**`12/12`**), **`teltonika-tcp-gateway.spec.ts` (`10/10`)**, **`health.service.spec.ts` (`8/8`)**, `samsara-adapter.spec.ts` (`7/7`), `geotab-adapter.spec.ts` (`6/6`), **`oem-sync-security.spec.ts` (`7/7`)**, `integration-onboarding.spec.ts` (`7/7`) |
| **`@fleetos/mobile` Unit & Auth (`vitest 5.1.2`)** | `npm.cmd test` (`task-9164`) | `0` | `1` file / **`3` tests** | `0` | `0` | `test/mobile-auth.spec.tsx` (`3/3`) |
| **`@fleetos/web` Component & Unit (`vitest 5.1.2`, `jsdom@29.1.1`)** | `npm.cmd test` (`task-9164`) | `0` | `9` files / **`39` tests** | `0` | `0` | Includes `IntegrationsPage.spec.tsx` (`7/7`) & `ClipDivAndDesignSystem.spec.tsx` (`4/4`) |
| **`@fleetos/map-core` Unit (`vitest 5.1.2`)** | `npm.cmd test` (`task-9164`) | `0` | `1` file / **`3` tests** | `0` | `0` | Less than `400ms` |
| **Combined Monorepo Total** | `task-9164` | **`0`** | **`47` files / `227` tests** | **`0`** | **`10` files / `27` tests** | Skipped tests NEVER counted as passed locally (`27/27` passed in CI `#66`) |

### New / Expanded Security & Stage 2 Regression Tests Verified (`2026-12-29`, `task-9164`)
- `test/gps/teltonika-tcp-gateway.spec.ts` (**`10/10`**): **16 real `node:tls` X.509 TLS 1.2+/mTLS scenarios (`AUDIT-NEW-35` & `AUDIT-NEW-36`)** (leaf & CA validity checks, `x509.checkPrivateKey` mismatch block, Option A hot-reload policy immutability rejecting both `TLS-only -> mTLS` and `mTLS -> TLS-only`, no CA-inferred `mtlsEnabled`, serialized `restartListener()` concurrency lock, overlap pre-bind preservation, bounded client socket draining `activeConnections >= 1 -> 0` via `sock.end()`, same-port automatic rollback vs fail-closed `'error'` + zero plaintext fallback, mid-restart `onModuleDestroy()` wait/abort, pre- vs post-rotation wire `fingerprint256`/`serialNumber` inspection on new `tls.connect` handshakes, server-side `tlsSocket.authorizationError` X.509 rejection before/after rotation with zero `resolveDeviceByImei` calls, failed rotations leaving active listener alive, concurrent handshakes across live rotation, live CA trust-store rotation `ca1 -> ca1+ca2 -> ca2`, and disk-backed `TcpTelemetryService.reloadTlsCertificates()`), plus unpaired `ACK=0` (inline + BullMQ), `MAX_CONSECUTIVE_BAD_FRAMES=5`, SHA-256 `dataField` `packetFingerprint`, `10s` pre-auth `handshakeTimeoutMs`, prod non-loopback guard, and Codec 8/8E durability.
- `test/health.service.spec.ts` (**`8/8`**): Verified `tcpIngest` structured readiness states (`status`, `enabled`, `configured`, `validated`, `active`, `verified`, `operationallyReady`, `policySynchronized`, `listening`, `tlsEnabled`, `mtlsEnabled`, `mtlsConfigured`, `tlsCertExpiresAt`, `tlsCertFingerprint256`, `lastTlsRotationStatus`, `lastRestartStatus`, `lastError`) and fail-closed HTTP `503` degradation on `'restarting'`, `'error'`, expired cert, `mtlsConfigured && !mtlsEnabled` policy drift, or `queueDriver === 'bullmq' && !redisHealthy` (`AUDIT-NEW-35`/`36`).
- `test/gps/samsara-adapter.spec.ts` (`7/7`), `test/gps/geotab-adapter.spec.ts` (`6/6`), **`test/gps/oem-sync-security.spec.ts` (`7/7`)**, & `test/gps/integration-onboarding.spec.ts` (`7/7`): `X-Samsara-Event-Id` header hygiene, multi-page `StatusData` `GetFeed` pagination, live `checkAccountHealth()` `VERIFIED` state persistence, inactive `syncIntegrationDevices()` block, renewed Geotab `sessionId` survival on transient write errors, failed-persistence cursor/`lastSyncedAt` preservation, and DNS-pinned SSRF checks.
- `apps/web/test/IntegrationsPage.spec.tsx` (**`7/7`**): `GEOTAB` cross-field (`password || sessionId`) validation, non-webhook polling creation notice, `Sync Devices` & `Sync Telemetry` button wiring, `Rotate Credentials` `url` input + secret visibility toggle, Step 2 ARIA labels, and accurate protocol status badges.
- `test/security/ci-policy-gates.spec.ts` (**`10/10`**): Verifies ALL 12 `AUDIT-NEW-32` exception-matching safeguards (exact package, exact workspace, SemVer version & range matching, exact advisory ID set, expiry & calendar date checks, placeholder/agent approval ref rejection, missing justification/controls/reviewDate, critical unconditional block, duplicate ID/scope & malformed manifest blocks) PLUS all 15 `AUDIT-NEW-33` release-gate resilience scenarios (missing/empty/corrupted JSON, skipped/cancelled upstream jobs, critical/high vulns, multi-failure aggregation, real CLI `release-gate-decision.json` write).
- `test/security/tenant-rbac-guards.spec.ts` (**`6/6`**): Verifies `AUDIT-NEW-34` fail-closed empty permission behavior on explicit non-system custom roles (`isSystem: false`) and `[?#]` query-string scrubbing in `TenantContextGuard` audit metadata.
- `test/security/auth.service.spec.ts` (**`7/7`**): `AUDIT-NEW-25` concurrent refresh race atomic `updateMany`, `AUDIT-NEW-26` suspended org deny, `AUDIT-NEW-27` atomic `requestPasswordReset` user lock + prior token invalidation.
- `apps/web/test/AuthContextSync.spec.tsx` (**`2/2`**) & `apps/web/test/ReportsPage.spec.tsx` (**`3/3`**): `AUDIT-NEW-02` single-flight `/auth/refresh` mutex + removal of duplicate export refresh call.
- `apps/mobile/test/mobile-auth.spec.tsx` (**`3/3`**): `AUDIT-NEW-03` mobile concurrent/staggered `/auth/refresh` single-flight mutex, network timeout/error handling, and `MobileAuthProvider.hydrate()` token persistence.
- `test/gps/oem-sync-security.spec.ts` (**`7/7`**): SSRF URL blocks + `redirect: 'error'` + `AUDIT-NEW-28` DNS rebinding check (`169.254.169.254`, `100.64/10`, `::ffff:`, NAT64) + real loopback socket `302` redirect block + renewed session survival + inactive `syncIntegrationDevices()` block.
- `test/security/encryption.service.spec.ts` (**`6/6`**): `v2:<keyId>:` 3-key rotation chain, `v1` backward-compat, wrong-AAD/unknown-keyId reject, `KMS_KEY_ID` + fail-closed `KMS_PROVIDER=aws_kms`.
- `test/fleet/documents-storage-av.spec.ts` (**`6/6`**) & `test/health.service.spec.ts` (**`8/8`**): `ClamAvTcpScanner` loopback `clamd`, `503` degraded readiness, & `tcpIngest` `AUDIT-NEW-35` policy/readiness exposure.
- Preserved Phase D Stage 2 regressions (`task-9164`): `protocol-ingestion.spec.ts` (`5/5`), `webhook-security.spec.ts` (`5/5`), `telemetry-processor-and-security.spec.ts` (`5/5`), `queues-and-sweepers.spec.ts` (`12/12`, incl. `bullmq-shutdown.compat.ts` isolation tests), `samsara-adapter.spec.ts` (`7/7`), `geotab-adapter.spec.ts` (`6/6`), `integration-onboarding.spec.ts` (`7/7`), `IntegrationsPage.spec.tsx` (`7/7`).

### Live `npm audit` & Policy Script Results (`task-9173`, `2026-12-29` — Post `node-forge@1.6.0` Patch)
- **Production (`--omit=dev`):** `critical: 0`, `high: 2` (`tar@7.5.24`, `image-size@1.2.1` — `@fleetos/mobile`; `node-forge` resolved cleanly `1.4.4 -> 1.6.0`), `moderate: 19`, `total: 21` (**`BLOCKED` exit `1` in `ci-dependency-audit.mjs` until Expo/RN major migration or owner exception approval**).
- **Per-Workspace Prod:** `@fleetos/api` (`0 crit / 0 high / 3 mod`), `@fleetos/web` (`0/0/0`), `@fleetos/shared-types` (`0/0/0`), `@fleetos/map-core` (`0/0/0`), `@fleetos/mobile` (`0 crit / 2 high / 17 mod`).
- **Full (incl. dev):** `critical: 0`, `high: 2` (**`devOnlyHighOrCrit: 0`** after upgrading `jsdom@^29.1.1` / `parse5@8.1.1`), `moderate: 20`, `total: 22`.

---

## 2. Classification of All 27 Locally Skipped Tests

Every locally skipped test resides inside `apps/api/test/integration/*.integration.spec.ts` (detailed line-by-line in [PHASE_D_STAGE2_SKIPPED_TEST_ANALYSIS.md](./PHASE_D_STAGE2_SKIPPED_TEST_ANALYSIS.md)), and **all `27/27` passed (`0` failed, `0` skipped, `0` todo)** in **CI Runs `#51` (`51608110313`), `#52` (`51626354389`), `#65` (`52547708619`), and `#66` (`52573280130`)**:
- **Requires Docker/Redis infrastructure (`6` tests — executable in CI):** `distributed-throttle-redis.integration.spec.ts` (`3`), `queue-redis.integration.spec.ts` (`3`).
- **Requires Docker/MinIO S3 (+ PG) infrastructure (`2` tests — executable in CI):** `object-storage-minio.integration.spec.ts` (`2`).
- **Requires PostgreSQL 16 + PostGIS 3.4 (+ Redis) infrastructure (`19` tests — executable in CI):** `phase-e-fleet-ops.integration.spec.ts` (`1`), `phase-fghi-rls.integration.spec.ts` (`1`), `phase-g-auth.integration.spec.ts` (`1` — includes live PG concurrent `requestPasswordReset` + `/auth/refresh` race tests verified in Run `#52`), `phase-i-reports.integration.spec.ts` (`1`), `postgis-spatial.integration.spec.ts` (`3`), `telemetry-pipeline-e2e.integration.spec.ts` (`4`), `tenant-rls.integration.spec.ts` (`8`).
- **Still Requiring External Credentials / Hardware / Provisioning Outside CI (not runnable anywhere yet):** Live `clamd` EICAR test (`F-05`), live Cloud KMS rotation (`AUDIT-NEW-23`), live Samsara/MyGeotab sandboxes (`D-04`/`D-05`), physical GPS hardware bench (`D-06`), external OWASP pentest (`M-05`), Playwright/load/a11y (`L-01`–`L-05`), and staging rollout (`M-06`).

---

## 3. Live GitHub Actions Verification (**Run `#66` / `52573280130` on `bf1b731a2260a8c7463c48449dfe9eb0e39a8af1`**, Following `#54`–`#65`)

| Job | Job ID | Outcome | Verified Evidence |
|---|---|---|---|
| `app-verify` | `162670704536` | `success` | **`total=27 passed=27 failed=0 skipped=0 todo=0`** (`telemetry-pipeline-e2e` `4/4` `0` errors), Step 13 MapLibre WebGL smoke, `M-01` restore `postgis=3.4 USE_GEOS=1 USE_PROJ=1 USE_STATS=1 rls_tables=29 force_rls=29 roles=10` |
| `build-api-image` | `162670704325` | `success` | Real API Docker image built & booted; live `/health/live` `200` + `/health/ready` `503` verified (`AUDIT-NEW-30`) |
| `build-web-image` | `162670704663` | `success` | Real Web Docker image built & booted; live `GET /` `200` verified |
| `trivy-api` | `162671440517` | `success` | `aquasec/trivy:0.77.0` **`PASS: critical=0(fixable=0), high=0(fixable=0)`** |
| `trivy-web` | `162671855190` | `success` | `aquasec/trivy:0.77.0` **`PASS: critical=0(fixable=0), high=0(fixable=0)`** |
| `dependency-audit` | `162670704403` | `failure` *(Policy Block)* | Intentionally `BLOCKED` strictly on unapproved prod high `@fleetos/mobile` `tar@7.5.24` & `image-size@1.2.1` (`AUDIT-NEW-31`; `node-forge@1.6.0` cleared!) |
| `release-gate` | `162672640246` | `failure` *(Policy Block)* | Intentionally `BLOCKED` strictly on `dependency-audit` (`app-verify` passed); uploaded all **6** artifacts (`release-gate-decision` `1,873` B (`18165314568`), `dependency-audit-reports` `16,734` B (`18166412619`), `trivy-api-reports` `16,653` B (`18165868586`), `trivy-web-reports` `12,063` B (`18166129781`), `fleetos-api-image` `120,351,758` B (`18165364217`), `fleetos-web-image` `190,221,678` B (`18165828823`)) |
