# FleetOS — Next Phase / Stage Proposal (Awaiting Owner Authorization)

**Date:** 2026-12-17  
**Baseline:** `main` @ `3ca189d`  
**Current Execution State:** **AUDIT COMPLETE — IMPLEMENTATION NOT STARTED — AWAITING EXPLICIT PROJECT OWNER APPROVAL.**

---

## 1. Recommended Next Stage: **Targeted Hardening Batch 1 — Auth, Session & Invitation Correctness**

**Scope (Strictly Bounded — Zero Phase D Stage 2 OEM work, Zero Unrelated Refactors):**
1. **`AUDIT-NEW-01` (`P0`):** Replace non-atomic single-use token updates in `auth.service.ts` (`confirmEmailVerification`, `confirmPasswordReset`) and `organizations.service.ts` (`acceptInvitation`) with atomic `updateMany({ where: { id, usedAt/acceptedAt: null, expiresAt: { gt: now } } })` + `count === 1` check inside `$transaction`.
2. **`AUDIT-NEW-02` (`P1`):** Add a single-flight `/auth/refresh` promise mutex to `apps/web/src/lib/api-client.ts`, remove the duplicate manual refresh + `refreshSession()` double-call in `apps/web/src/app/reports/page.tsx`, and coordinate `BroadcastChannel` tab refreshes cleanly.
3. **`AUDIT-NEW-03` (`P1`):** Pass `onTokensRotated` inside `MobileAuthProvider.hydrate()` (`apps/mobile/src/lib/mobile-auth-context.tsx`), add `try/catch` + `AbortSignal.timeout` + single-flight mutex to `apps/mobile/src/lib/mobile-api.ts`.
4. **`AUDIT-NEW-04` (`P1`):** Wire `MailerService` into `OrganizationsService.createInvitation()` (returning honest email delivery status without logging tokens), and complete `/users` role-change / member-suspend controls with last-`ORG_OWNER` protection (`K-05`).
5. **`AUDIT-NEW-05` (`P2`) & `AUDIT-NEW-14` (`P3`):** Decouple `requestPasswordReset()` SMTP latency from HTTP timing (or normalize response path), require explicit `CORS_ORIGIN` in staging/production (`security.config.ts`), and sanitize `PrismaService.onModuleInit()` error logging.

---

## 2. Why This Stage Should Come First
- **Zero external blockers:** Every item in Batch 1 can be implemented and verified immediately using existing repo tooling + CI PostGIS/Redis (no OEM docs, physical hardware, ClamAV, LLM key, or staging cloud required).
- **Highest real-world security & UX ROI:** Eliminates the only newly discovered `P0` concurrency race (`AUDIT-NEW-01`) and three active `P1` defects that break real user logins/exports/invitations right now (`AUDIT-NEW-02`, `AUDIT-NEW-03`, `AUDIT-NEW-04`).
- **Prerequisite for reliable E2E (`L-01`):** Fixing web/mobile refresh-token races first prevents flaky false-positive logouts during Playwright E2E and staging validation.

---

## 3. Measurable Acceptance Criteria for Batch 1
- Concurrent replay unit + live PG CI tests prove **exactly 1 of N** concurrent `confirmEmailVerification`, `confirmPasswordReset`, and `acceptInvitation` calls succeeds.
- Web component tests prove parallel `401` responses (and `/reports` export `401` retry) execute **exactly 1** `POST /auth/refresh` call (zero reuse-detection logout).
- Mobile unit/logic tests (or extracted helper tests verified under Vitest + `tsc`) prove startup `hydrate()` persists rotated tokens to SecureStore & handles refresh network/timeout errors cleanly.
- Invitation unit + UI tests prove `createInvitation()` invokes `MailerService` when configured, never leaks plaintext tokens into logs/DB, and rejects removing/demoting the last `ORG_OWNER`.
- `security.config.ts` throws on missing `CORS_ORIGIN` in `staging`/`production`, and `PrismaService` startup logs scrub credentials.
- `prisma validate`, `typecheck` (`5/5`), `lint` (`0` warnings/errors), `build`, full `npm test`, and CI PostGIS/Redis/MinIO suites all pass with `0` regressions.
- Explicit Project Owner authorization required before pushing to GitHub or proceeding to Batch 2 (`AUDIT-NEW-06`, `AUDIT-NEW-11`, `AUDIT-NEW-12`, `AUDIT-NEW-18`).

---

## 4. External Inputs Needed Separately (Parallel Non-Blocking Prep)
- **Phase C:** Explicit Project Owner sign-off if closing `C-01`–`C-21` as `ACCEPTED`.
- **Phase D Stage 2 (`D-04`–`D-06`):** Official Samsara/MyGeotab docs + sandbox tokens, or physical GPS tracker model/firmware/protocol PDF/hex captures (see [REMAINING_QUALIFICATIONS.md](./REMAINING_QUALIFICATIONS.md) §2).
- **Phase F / H / K / M:** ClamAV daemon (`F-05`), TLS/AUTH SMTP credentials (`K-01`), `AI_API_KEY` (`H-01`), payment sandbox (`K-04`), staging environment (`M-06`), and pentest window (`M-05`).
