# FleetOS — Prioritized Remediation Roadmap (P0–P3)

**Date:** 2026-12-17  
**Baseline:** `main` @ `3ca189d` (`128` total tracked issues: `110` original + `18` newly discovered `AUDIT-NEW-01`–`AUDIT-NEW-18`)  
**Rule:** Execute **one authorized batch/stage at a time**. Do not start the next stage without explicit Project Owner approval.

---

## Priority Definitions
- **P0 — Critical:** Security/auth bypass, cross-tenant exposure, data corruption, unpatched critical/high customer-facing risks, missing AV gate.
- **P1 — High:** Core workflow broken, session-revocation bugs, dropped tokens, missing E2E, blocked OEM/SMTP/staging gates.
- **P2 — Medium:** Incomplete features, scalability gaps, unwired helpers, container/CI hardening, mobile completeness.
- **P3 — Low:** Minor enhancements, defense-in-depth cleanups, documentation consistency.

---

## P0 — Critical Unresolved Items

| ID | Business Impact | Technical Impact | Root Cause | Dependencies | Complexity | Order | Acceptance Criteria |
|---|---|---|---|---|---|---|---|
| **AUDIT-NEW-01** | Account takeover / duplicate verification or invite acceptance under race conditions. | Non-atomic single-use token consumption. | Check outside `$transaction`, `update({ where: { id } })` without `usedAt: null` / `acceptedAt: null`. | None | Low | **1** | Atomic `updateMany` + `count === 1` on `confirmEmailVerification`, `confirmPasswordReset`, `acceptInvitation`; concurrent replay test proves only `1` succeeds. |
| **M-05** | Unscanned container images or unpatched CVEs block enterprise security review. | `3` high production advisories (`tar`, `image-size`, `postcss`), no Trivy scan, no external pentest. | Transitive Expo/Next-15 deps; no Trivy job; no pentest engagement. | `next@16`/Expo window + external vendor | High | **5** | Zero unmitigated critical/high runtime CVEs (or documented non-reachable triage), pinned Trivy scan green in CI, external pentest findings closed. |
| **F-05** | Uploaded customer files stay permanently `QUARANTINED` (`403`) — cannot download. | No live AV engine inspecting uploaded streams. | External ClamAV daemon not provisioned. | ClamAV infra | Medium | **Ext-1** | Live ClamAV daemon connected (`AV_SCANNER=clamav`), EICAR payload quarantined (`INFECTED`), clean PDF transitions `CLEAN` and downloads. |

---

## P1 — High Unresolved Items

| ID | Business Impact | Technical Impact | Root Cause | Dependencies | Complexity | Order | Acceptance Criteria |
|---|---|---|---|---|---|---|---|
| **AUDIT-NEW-02** | Users unexpectedly logged out on multi-widget pages, CSV/PDF exports, or multi-tab org switches. | Parallel `POST /auth/refresh` hits rotating-token reuse detection and revokes session. | Missing single-flight mutex in `api-client.ts`; `reports/page.tsx:101` calls `refreshSession()` after manual refresh; uncoordinated `BroadcastChannel` refresh. | None | Low–Med | **2** | Single-flight refresh promise shared across callers; `reports/page.tsx` reuses `api-client.ts` or single refresh helper; zero double-refresh under parallel `401` tests & multi-tab switch test. |
| **AUDIT-NEW-03** | Mobile drivers logged out on app restart after 15m token expiry. | `hydrate()` discards newly rotated refresh token, storing revoked token. | Missing `onTokensRotated` in `mobile-auth-context.tsx:50`; no refresh mutex/error catch/timeout in `mobile-api.ts:77`. | None | Low | **3** | `hydrate()` persists rotated tokens to SecureStore & state; `mobile-api.ts` catches network errors + timeout + single-flight refresh; unit tests pass. |
| **AUDIT-NEW-04** | Admins click `Send Invitation` but invited teammates never receive a token or link; no role/suspend actions. | `createInvitation()` drops `rawToken` after hashing. | Missing `MailerService` call & optional one-time UI copy link; incomplete `/users` UI (`K-05`). | `AUDIT-NEW-06` for prod SMTP; copy-link fallback works now | Medium | **4** | Invitations dispatch via `MailerService` when configured (never logged in plaintext) and return honest delivery status; org role-change/suspend endpoints with last-`ORG_OWNER` guard + UI tests pass. |
| **L-01** | Regressions across CRUD/auth/admin/reports go uncaught in real browser flows. | Only mocked MapLibre smoke (`smoke:maplibre`) executes in browser. | No full-stack Playwright E2E suite yet. | `AUDIT-NEW-02`, `AUDIT-NEW-04` | High | **7** | Playwright suite in CI exercises login, org switch, CRUD, documents, reports, `/admin`, `/settings`, and tenant isolation against live API+PG+Redis. |
| **A-02** / **K-01** | Users cannot receive reset, verification, or invite emails in production. | Outbound SMTP unverified; plaintext client incompatible with cloud relays. | `AUDIT-NEW-06` + no SMTP credentials/Mailpit CI run. | External SMTP + `AUDIT-NEW-06` | Medium | **Ext-2** | Mailpit CI E2E + staging TLS/AUTH SMTP delivery verified for verify/reset/invite. |
| **D-04** / **D-05** / **D-06** | Commercial OEM and physical tracker onboarding unavailable. | Blocked adapters throw `BLOCKED`. | Missing vendor API docs/tokens and physical device model/firmware/captures. | External hardware/vendor specs | High | **Ext-3** | Verified parser + live sandbox/bench frames + normalized DB persistence + replay/tenant tests. |
| **H-01** | AI Assistant operates in deterministic keyword mode instead of live LLM tool selection. | `AI_PROVIDER=none` / absent `AI_API_KEY`. | External LLM credentials absent. | External `AI_API_KEY` | Low | **Ext-4** | Live Gemini/OpenAI tool-selection + guardrail + quota test passes in staging. |
| **M-06** | No proven cloud deployment or rollback path. | Runbook & rollback SQL unexecuted on staging. | No staging environment provisioned. | Cloud staging infra | High | **Ext-5** | Staging deploy, TLS, health/readiness, smoke tests, and rollback drill archived cleanly. |

---

## P2 — Medium Unresolved Items

| ID | Business Impact | Technical Impact | Root Cause | Dependencies | Complexity | Order | Acceptance Criteria |
|---|---|---|---|---|---|---|---|
| **AUDIT-NEW-05** | Attackers can distinguish registered emails via reset latency when SMTP is enabled. | Synchronous SMTP call only for existing users. | Inline `mailerService.sendTransactionalEmail()` inside HTTP handler. | `AUDIT-NEW-06` (optional BullMQ mail queue) | Low | **4b** | Reset email queued async (or uniform response dispatch path); timing-independent handler verified in unit test. |
| **AUDIT-NEW-06** | `MailerService` fails on SES/SendGrid/Postmark/Gmail (`STARTTLS`/`AUTH`) and multi-line `EHLO`. | Raw `node:net` client ignoring `SMTP_SECURE`/`USER`/`PASS`. | Simplified Phase K prototype adapter. | None (or Mailpit container in CI) | Medium | **4c** | Full TLS/STARTTLS + SMTP `AUTH` + RFC 5321 multi-line response parsing (tested against Mailpit + mocked TLS/EHLO server). |
| **AUDIT-NEW-07** | Users configure notification channels/min priority in `/settings`, but alerts ignore them. | `meetsMinimumPriority()` has `0` production callers. | Policy helper added without alert dispatcher integration. | `AUDIT-NEW-06` (for email) | Medium | **6** | Outbound alert dispatcher consults `NotificationPreference` (`inAppEnabled`, `emailEnabled`, `pushEnabled`, `minPriority`) under tenant RLS. |
| **AUDIT-NEW-08** | Large reports can OOM Node API; export job status misreports `COMPLETED` without artifact; `cancelJob` unreachable. | Inline execution; `findMany` lacks `take` cap; `streamCsv` buffers full report array; no 24h S3 reaper. | Prototype implementation inside HTTP request lifecycle. | Existing BullMQ (`D-01`) + S3 (`F-01`) | High | **6b** | Cursor-paginated/chunked SQL streaming, BullMQ async worker jobs with genuine `PENDING→RUNNING→COMPLETED/FAILED/CANCELLED`, honest `503`/status when S3 absent, and scheduled 24h S3 expiry reaper. |
| **AUDIT-NEW-09** | Cancelled/expired-trial tenants can keep adding fleet resources; retention days unenforced. | `EntitlementService` skips `status` & `trialEndsAt` checks; unused flags. | Phase K billing lifecycle incomplete. | Product policy (`K-04`) | Medium | **6c** | `assert*Quota` enforces active/grace subscription state & trial expiry; retention policy reaper reads `telemetryRetentionDays`. |
| **AUDIT-NEW-10** / **J-01** | Drivers lose offline actions on app restart or conflict. | Volatile `Map`, `0` screen imports, silent deletion on `409`/retry cap, `0` mobile tests. | Foundation-only Phase J start. | Mobile storage pkg + test runner | High | **8** | AsyncStorage/SQLite backing, wired trip/fuel screens, returned conflict/DLQ records, and mobile Vitest/Jest tests passing. |
| **AUDIT-NEW-11** | Larger container attack surface; API healthcheck ignores readiness; missing Web/Mailpit/MinIO healthchecks. | Unpruned `node_modules`; liveness-only Docker probe. | Baseline Dockerfiles never trimmed or tested in CI. | `AUDIT-NEW-12` | Low | **5b** | Pruned prod `node_modules`, API `HEALTHCHECK` hits `/api/v1/health/ready`, Web/MinIO/Mailpit healthchecks added, `docker build` verified in CI. |
| **AUDIT-NEW-12** | Over-scoped CI `GITHUB_TOKEN`, mutable action tags, no image build validation, warning-only audit. | `.github/workflows/ci.yml` gaps. | Incremental CI additions without full hardening pass. | None | Low | **5c** | Top-level `permissions: contents: read`, SHA-pinned Node-22+ actions, `docker compose config` & `docker build` checks in CI. |
| **I-05** | Unmeasured large-dataset export performance. | No live S3 job + 50k-row RAM benchmark recorded. | Deferred to benchmark pass. | `AUDIT-NEW-08` | Medium | **9** | Live MinIO job E2E + measured 50k-row peak RSS report. |
| **K-03** / **K-04** / **K-05** / **K-06** / **H-05** | Admin mutations, billing webhooks, role mgmt E2E, token-email E2E, AI UI E2E incomplete. | Partial foundations awaiting policy/SMTP/E2E. | Cross-phase dependencies. | `K-01`, `L-01`, billing sandbox | Med–High | **8–9** | See [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md). |
| **J-02**–**J-05** | Mobile lacks native map, push tokens, camera uploads, and EAS/export builds. | Unstarted Phase J features. | Expo dev build/creds | High | **10** | Native map, push, receipt upload, and `expo export` CI check green. |
| **L-02**–**L-05** | No measured RPS/latency, 5k-vehicle PostGIS plan, WS fan-out benchmark, or `axe-core` audit. | Performance/a11y unexecuted. | Target env + `L-01` | Med–High | **9** | Archived benchmark JSON, `EXPLAIN ANALYZE` GiST proof, WS storm leak-free report, zero critical `axe-core` issues. |

---

## P3 — Low Unresolved Items

| ID | Summary | Acceptance Criteria |
|---|---|---|
| **AUDIT-NEW-13** | Escalate expiring docs from `HIGH` warning (`<=30d`) to `CRITICAL` once expired (`maintenance-sweeper.worker.ts:361-396`). | Separate `expiryWarningAlertedAt` vs `expiredAlertedAt` (or priority check) with unit + PG test. |
| **AUDIT-NEW-14** | Require explicit `CORS_ORIGIN` in staging/prod (`security.config.ts`); sanitize startup PG error log (`prisma.service.ts:149`). | Fail-fast prod startup when `CORS_ORIGIN` missing; `sanitizeConnectionErrorMessage` tested. |
| **AUDIT-NEW-15** | Meter LLM tokens even when no tool selected (`ai-assistant.service.ts:135`); send Gemini key via `x-goog-api-key` header. | Usage recorded on every provider call; Gemini header verified via mocked `fetch` test. |
| **AUDIT-NEW-16** | Add `entityType` selector (`VEHICLE`/`DRIVER`/`FUEL`/`MAINTENANCE`/`ORGANIZATION`) on `/documents`; deprecate/guard legacy `POST /documents`. | UI uploads all 5 entity types cleanly; legacy endpoint explicitly deprecated or requires upload workflow. |
| **AUDIT-NEW-17** | Pass caller `tx` into geofence `alertsService.createOrDeduplicate(..., tx)` (`geofences.service.ts:345`). | Transactional rollback test proves geofence event & alert commit/roll back atomically. |
| **AUDIT-NEW-18** | Reconcile stale docs (`SECURITY_AUDIT.md`, `PROJECT_STATUS.md`, `TESTING_AND_VERIFICATION_REPORT.md`, `DEVELOPMENT_ROADMAP.md`, `README.md`, `CHANGELOG.md`, `TODO.md`, `.env.example`, `C-20` ref `M-06`→`M-04`, `next lint` migration, mandatory backup checksum option). | Zero contradictions across root docs; `.env.example` matches actual env reads. |
| **INFRA-REM-01** | Execute `docker compose config` against loopback-only `127.0.0.1:` bindings. | Passes inside CI step (`AUDIT-NEW-12`). |
| **B-12** | Local Windows workstation lacks Docker/PG/Redis/MinIO (`ACCEPTED_RISK`). | Optional local Docker Desktop install. |

---

## Recommended Bounded Execution Sequence
1. **Batch 1 (Auth, Session & Invitation Correctness — *Recommended Next*):** `AUDIT-NEW-01`, `AUDIT-NEW-02`, `AUDIT-NEW-03`, `AUDIT-NEW-04` (+ `AUDIT-NEW-05` & `AUDIT-NEW-14`).
2. **Batch 2 (CI, Container & SMTP Hardening):** `AUDIT-NEW-06`, `AUDIT-NEW-11`, `AUDIT-NEW-12`, `INFRA-REM-01`, `AUDIT-NEW-18`.
3. **Batch 3 (Async Jobs, Entitlements, Alerts, AI & Docs Fixes):** `AUDIT-NEW-07`, `AUDIT-NEW-08`, `AUDIT-NEW-09`, `AUDIT-NEW-13`, `AUDIT-NEW-15`, `AUDIT-NEW-16`, `AUDIT-NEW-17`.
4. **Batch 4 (Quality & Scale Gates):** `L-01` (Playwright E2E covering `K-05`, `K-06`, `H-05`, `G-03`), `L-02`–`L-05`, `I-05` benchmark.
5. **Batch 5 (Mobile Native Completion):** `AUDIT-NEW-10`, `J-01`–`J-05`.
6. **External-Dependency Tracks (gated on credentials/hardware/infra):** `F-05` (ClamAV), `K-01`/`A-02` (SMTP), `H-01` (`AI_API_KEY`), `K-04` (billing sandbox), `D-04`–`D-06` (OEM/device), `M-05` (Trivy + `next@16`/Expo + pentest), `M-06` (staging rollout).
