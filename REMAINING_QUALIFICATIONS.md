# FleetOS — Remaining Qualifications Inventory (Prioritized P0–P3)

**Date:** 2026-12-17  
**Baseline Commit / CI:** `8e2c73eeef3c99e3d9b658730169100017b5fd5d` — GitHub Actions Run `#39` (`49883347111`, `completed / success`, **`27/27`** live specs passed, strict `M-01` restore drill passed)  
**Register Totals (`110` unique IDs):** `VERIFIED: 83` | `IMPLEMENTED: 10` | `OPEN: 10` | `BLOCKED: 6` | `ACCEPTED_RISK: 1` | `DEFERRED: 0` | `ACCEPTED: 0`

---

## 1. All 27 Non-VERIFIED Issues (Prioritized)

| Priority | Issue ID | Status | Remaining Qualification | Why It Matters | Required Action | External Dependency | Can Be Completed Now? |
|---|---|---|---|---|---|---|---|
| **P0** | **M-05** | `IMPLEMENTED` | Trivy container scan, external OWASP API Top-10 pentest, and 3 remaining high advisories (`tar`, `image-size`, `postcss`). | Unaudited prod images/CVEs or pen-test findings block customer launch. | Schedule `next@16`/Expo major upgrades, add pinned Trivy scan, engage external pentest. | External pentest & major-upgrade QA window | Partially (Trivy) |
| **P0** | **F-05** | `BLOCKED` | Live ClamAV daemon (`INSTREAM`) EICAR detection test. | Uploads stay fail-closed `QUARANTINED` (`403`) until live AV runs. | Deploy ClamAV sidecar (`AV_SCANNER=clamav`), run EICAR test. | ClamAV daemon (`CLAMAV_HOST`/`CLAMAV_PORT`) | No |
| **P1** | **A-02** | `IMPLEMENTED` | Live SMTP delivery of email verification & password-reset tokens. | Auth DB lifecycle is verified live (`G-04`), but outbound email flow is unverified. | Configure Mailpit/SMTP and run end-to-end delivery + confirm test. | SMTP relay / Mailpit (`K-01`) | No |
| **P1** | **K-01** | `BLOCKED` | Live transactional SMTP / Mailpit dispatch & invitation email wiring. | Users cannot receive reset/verification/invitation links in production. | Wire invitations into `MailerService`, test live SMTP/Mailpit delivery + bounces. | SMTP credentials / relay | No |
| **P1** | **D-04** | `BLOCKED` | Official Samsara API v2 adapter & HMAC webhook test. | Blocks commercial Samsara fleets. | Implement official API v2 cursor/HMAC parser once docs & token exist. | Samsara API docs, sandbox token, Stage 2 approval | No |
| **P1** | **D-05** | `BLOCKED` | Official MyGeotab `Authenticate`/`GetFeed` adapter. | Blocks commercial Geotab fleets. | Implement official MyGeotab feed adapter once docs & test DB exist. | MyGeotab docs, test account, Stage 2 approval | No |
| **P1** | **D-06** | `BLOCKED` | Physical GPS device parser (TCP/UDP/MQTT / Teltonika / GT06 / Concox). | Blocks physical tracker onboarding until model is confirmed. | Identify device using checklist below, capture real frames, implement adapter. | Physical GPS model, firmware, protocol doc | No |
| **P1** | **H-01** | `BLOCKED` | Live LLM provider call verification (`gemini`/`openai`). | Orchestrator & guardrails are unit-tested; live model behavior unverified. | Provision `AI_API_KEY`, run live tool-calling & guardrail regression suite. | External LLM API key | No |
| **P1** | **M-06** | `OPEN` | Staging cloud rollout, TLS, reverse proxy, and live rollback drill. | Written runbook & rollback SQL do not prove staging cutover safety. | Provision staging infra, execute deploy + rollback + health checks. | Cloud/staging environment & DNS/TLS | No |
| **P1** | **L-01** | `OPEN` | Full Playwright Chromium E2E suite against live API + DB + Next.js. | `smoke:maplibre` covers Live Tracking; full multi-role CRUD/auth E2E missing. | Add Playwright E2E suite covering login, CRUD, tenant switch, docs, reports, admin. | Playwright runner setup | Yes |
| **P2** | **I-05** | `IMPLEMENTED` | Live S3 presigned artifact download & `>=50k`-row memory benchmark. | Streaming CSV & job API exist; large-dataset RAM & live S3 job flow untested. | Run live `ReportExportJobsService` MinIO test + RAM profiling benchmark. | Target benchmark env | Yes (CI) |
| **P2** | **K-03** | `IMPLEMENTED` | Tenant suspension mutation endpoints & dual-approval impersonation guardrails. | Read-only `/admin` UI + `SuperAdminGuard` verified; support mutations pending. | Add audited suspend/reactivate endpoints with tests; keep impersonation restricted. | Product policy decision | Yes |
| **P2** | **K-04** | `OPEN` | Subscription tier upgrades/downgrades, trial expiry & billing webhooks. | `EntitlementService` enforces quotas; payment lifecycle missing. | Add webhook signature verification & sandbox billing flow. | Payment gateway sandbox credentials | No |
| **P2** | **K-05** | `IMPLEMENTED` | Last-`ORG_OWNER` downgrade guard edge-case test & Playwright E2E. | Backend & `/users` UI exist; browser E2E pending (`L-01`). | Add E2E + explicit negative last-owner test. | `L-01` Playwright | Yes |
| **P2** | **K-06** | `IMPLEMENTED` | Browser E2E for `/reset-password` & `/verify-email` with real emailed tokens. | Component tests pass (`DocumentsAndAuthPages.spec.tsx`); live token flow blocked. | Execute Playwright flow once Mailpit/SMTP (`K-01`) runs. | SMTP (`K-01`) & `L-01` | No |
| **P2** | **H-05** | `IMPLEMENTED` | Playwright visual/DOM E2E for grounded `/ai-assistant` citations UI. | Next.js route builds cleanly; browser E2E pending (`L-01`). | Add Playwright test checking `providerUsed`/`dataFreshness`/`toolName`. | `L-01` | Yes |
| **P2** | **L-02** | `IMPLEMENTED` | Execute `infra/load/telemetry-benchmark.mjs` against target API+PG+Redis. | Script exists; no real RPS/p50/p95/p99 numbers recorded yet. | Run against staging/Docker stack and archive measured JSON report. | Running target API+PG+Redis stack | No |
| **P2** | **L-03** | `OPEN` | `5,000+`-vehicle PostGIS `EXPLAIN ANALYZE` & clustering stress test. | Confirms GiST index plans & UI frame rates at scale. | Seed `5,000+` vehicles in staging/CI benchmark and capture plans. | Dedicated perf test env | Partially |
| **P2** | **L-04** | `OPEN` | WebSocket concurrent fan-out & reconnect storm benchmark (`RedisIoAdapter`). | `M-04` verified HTTP rate limiting; WS multi-node load unbenchmarked. | Build Socket.IO load client test verifying zero cross-tenant leaks. | Target multi-node env | Partially |
| **P2** | **L-05** | `OPEN` | Automated `axe-core` accessibility & tablet/mobile audit across all 25 routes. | Keyboard/contrast/ARIA compliance not systematically verified. | Run `axe-core` Playwright audit + fix any contrast/label findings. | `L-01` | Yes |
| **P2** | **J-01** | `IMPLEMENTED` | Native AsyncStorage/SQLite backing for `OfflineActionQueue` & device tests. | Core queue engine passes `tsc --noEmit`; mobile lacks test runner & storage binding. | Bind persistent storage, add mobile test runner, verify on simulator/device. | Android/iOS simulator or physical device | Partially |
| **P2** | **J-02** | `OPEN` | Mobile live map integration. | Placeholder coordinates remain in mobile app. | Integrate native map consuming `/gps/spatial/viewport`. | Expo dev build / device | No |
| **P2** | **J-03** | `OPEN` | Expo push notification token registration & dispatch. | Needed for driver mobile alerts. | Add token storage + push adapter + preference check (`K-02`). | Expo/FCM/APNs credentials | No |
| **P2** | **J-04** | `OPEN` | Mobile camera & receipt upload to Phase F S3 endpoints. | Drivers need mobile proof/receipt capture. | Wire Expo camera/image picker -> `/documents/upload`. | Device/simulator | No |
| **P2** | **J-05** | `OPEN` | Expo Android/iOS production build (`EAS` / `expo export`). | Only `tsc --noEmit` runs in CI currently. | Add `expo export` CI check & EAS build configs. | Expo account / EAS secrets | Partially |
| **P3** | **INFRA-REM-01** | `IMPLEMENTED` | Run `docker compose config` against loopback-only `127.0.0.1:` bindings. | Static diff verified; Docker CLI absent locally. | Validate on Docker host / CI step. | Docker host | Yes (CI) |
| **P3** | **B-12** | `ACCEPTED_RISK` | Windows dev workstation lacks Docker, `psql`, Redis, MinIO, ClamAV, SMTP. | Accepted risk because CI runs all live services (`postgis/postgis`, `redis`, `chainguard/minio`). | Install Docker Desktop locally if local DB tests desired. | Local host tooling | Optional |

---

## 2. Physical GPS Device Onboarding Checklist (`D-06` — Project Owner Input Needed)

To unblock physical hardware integration without fabricating protocol assumptions, supply:
1. **Manufacturer & exact model number** (e.g., from enclosure label).
2. **Firmware version** (via vendor SMS/config tool).
3. **Supported transport:** TCP, UDP, HTTP/HTTPS webhook, or MQTT.
4. **Official protocol specification PDF** (frame headers, CRC, ACK format, auth/IMEI handshake).
5. **APN / SIM network configuration requirements** (carrier APN, static IP/TLS support).
6. **Target server address & port configuration method** (SMS command / configurator app).
7. **Authentication mechanism** (IMEI allowlist, device token, HMAC secret, mTLS cert).
8. **Sample captured raw hex/JSON frames** (normal moving, idle/ignition-off, speeding, low battery).
