# FleetOS — Documentation Reconciliation Report

**Date:** 2026-12-17  
**Baseline:** `main` @ `3ca189d`  
**Scope:** Cross-check of root governance, status, security, testing, roadmap, and operational documents against actual source code and freshly executed audit outputs.

---

## 1. Confirmed Contradictions & Stale Records (`AUDIT-NEW-18`)

| Document | Line(s) | Stale / Contradictory Statement | Actual Verified State | Recommended Update (When Authorized) |
|---|---|---|---|---|
| [SECURITY_AUDIT.md](./SECURITY_AUDIT.md) | `9`, `15–16` | Claims *"FleetOS is currently a Phase 1 scaffold, authentication, authorization, tenant isolation, and encrypted storage are not yet implemented"*; says email verify/reset & live RLS pending. | Full auth/RBAC/RLS (`29` `FORCE RLS` tables)/AEAD/S3/throttle/metrics are implemented & CI-verified (`49883347111`). | Archive lines 7–22 clearly as historical 2026-12-05 snapshot and link [SECURITY_FINDINGS_REPORT.md](./SECURITY_FINDINGS_REPORT.md). |
| [PROJECT_STATUS.md](./PROJECT_STATUS.md) | `65–66` | States *"Uncommitted / Unpushed"* and `145 passed \| 20 skipped` (`2026-12-16`) directly beneath line `8` citing `8e2c73e` / `49883347111` / `151 passed \| 27 skipped`. | Pushed through `3ca189d`; fresh local run `task-5619` passed **`151 passed \| 27 skipped`**. | Update §3 lines 65–66 to match pushed HEAD and `task-5619` / Run `49883347111` (and note Run `49884643883` not re-fetched). |
| [TESTING_AND_VERIFICATION_REPORT.md](./TESTING_AND_VERIFICATION_REPORT.md) | `52–54` | Lists *"S3/MinIO object storage uploads ... and PostgreSQL backup restore execution"* as *"Remaining Unverified"* right below line `48` documenting Run `49883347111` passing both. | `F-01`/`M-03` MinIO and `M-01` restore drill are CI-verified (`49883347111`); **remaining unverified** items are ClamAV, TLS SMTP, LLM, OEM/hardware, Playwright E2E, load/a11y, and staging rollout. | Reconcile §3 and reference [TEST_AND_VERIFICATION_REPORT.md](./TEST_AND_VERIFICATION_REPORT.md). |
| [DEVELOPMENT_ROADMAP.md](./DEVELOPMENT_ROADMAP.md) | `6`, `15–16` | Labels Stage 2+ & Phase E–M foundations as *"Unpushed"* / *"awaiting push authorization"*. | Pushed on `origin/main` through `3ca189d`. | Update push status cleanly; retain Owner Acceptance Pending markers. |
| [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md) | `4`, `148`, `171`, `268–269`, `278–279`, `292`, `238–241` | Line `4` cites `8e2c73e` instead of `3ca189d`; `C-20` line `148` cites `M-06` instead of `M-04`; `D-08`, `F-03`, `F-04`, `G-01`, `G-02`, `H-04`, `SEC-REM-02`, `API-REM-01`, `DB-REM-01` still contain stale *"Live PG/CI Pending"* text; `K-02` lacks prominent *"enforcement unwired"* caveat. | **Addressed cleanly via appended Stage 1 Audit Validation section in `MASTER_ISSUE_REGISTER.md` while preserving all 110 original historical entries intact.** | Follow-up status/evidence cleanup after each authorized remediation batch. |
| [.env.example](./.env.example) | `39`, `54–56`, `93` | Documents `STORAGE_PROVIDER=s3` (unused), `SMTP_SECURE`/`SMTP_USER`/`SMTP_PASS` (silently ignored by `mailer.service.ts`), and `THROTTLE_AUTH_FAIL_POLICY=local_fallback` without strong prod warning. | `object-storage.service.ts` ignores `STORAGE_PROVIDER`; `mailer.service.ts` ignores `SMTP_SECURE`/`USER`/`PASS`. | Remove/implement unused flags and add bold prod warning on `THROTTLE_AUTH_FAIL_POLICY`. |
| `README.md`, `CHANGELOG.md`, `TODO.md` | Top sections | Still anchored around Phase B/C summaries; lag behind Phases D–M remediation and new `AUDIT-NEW-01`–`18` findings. | Pushed HEAD is `3ca189d` with Phases D–M foundations & `128` tracked audit issues. | Refresh during Batch 2 docs reconciliation. |

---

## 2. Historical vs Current vs Owner-Acceptance Distinction

| Category | Accurate Statement as of `2026-12-17` |
|---|---|
| **Historical Snapshots** | `COMPLETE_CODEBASE_AUDIT.md`, `IMPLEMENTATION_GAP_REPORT.md`, `PHASE_C_*`, `PHASE_D_STAGE1_*` are historical checkpoints — preserved untouched for audit traceability. |
| **Current Verified Code/Test Baseline** | `main` @ `3ca189d`; fresh local `task-5619` (`151 passed \| 27 skipped`, `typecheck` `5/5`, `lint` `0`, `prisma validate` PASS); live `npm audit` `task-5646` (`0` critical, `3` high, `32` moderate). |
| **Prior CI Record** | Run `#39` (`49883347111` on `8e2c73e`): `20/20` steps `success`, `27/27` live specs passed, strict `M-01` restore drill passed (`postgis=3.4 rls_tables=29 force_rls=29 roles=10`). *(Run `49884643883` not re-fetched during this audit.)* |
| **Explicit Owner Acceptance** | **Phase C:** `Pending` (not marked `ACCEPTED`). **Phase D Stage 1:** Accepted per recorded docs. **Phase D Stage 2+ & Phases E–M:** `Pending` — zero self-granted `ACCEPTED` statuses. |
| **External Blockers** | ClamAV (`F-05`), TLS/AUTH SMTP (`K-01`), `AI_API_KEY` (`H-01`), billing sandbox (`K-04`), Samsara/MyGeotab/physical GPS (`D-04`–`D-06`), staging infra (`M-06`). |

---

## 3. Operational Script Documentation Notes
- `infra/scripts/restore-postgres.sh:21` skips SHA-256 verification silently if `<dump>.sha256` is absent; document and enforce checksum presence (unless explicit override flag).
- `infra/scripts/backup-postgres.sh:15` uses `--no-owner --no-acl` and produces unencrypted dumps; runbooks must explicitly remind operators to (a) encrypt dumps with KMS/GPG off-host and (b) re-run `infra/scripts/provision-db-roles.sh` after restore.
