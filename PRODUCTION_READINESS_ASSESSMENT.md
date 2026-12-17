# FleetOS — Production Readiness Assessment

**Assessment Date:** 2026-12-17  
**Repository / HEAD:** `OGlordchaliya/FLEETOS` (`main` @ `3ca189d`)  
**FINAL VERDICT:** **`NO-GO FOR LIVE CUSTOMER TRAFFIC`**

---

## 1. Readiness Scorecard by Domain

| Domain | Rating | Ready for Prod? | Key Justification |
|---|---|---|---|
| **Multi-Tenant DB Security & RLS** | Strong (`8.5/10`) | Yes *(CI-verified)* | `29` `FORCE RLS` tables, `fleetos_app` vs `fleetos_auth` split, `SECURITY DEFINER` pinned `search_path`/`REVOKE`, strict `M-01` restore drill (`49883347111`). Minor backup checksum/encryption hardening pending. |
| **Core Auth, Sessions & Invitations** | **Needs Fix (`5.5/10`)** | **No** | Solid Argon2id/MFA/JWT foundation, **but** blocked by `AUDIT-NEW-01` (token TOCTOU race), `AUDIT-NEW-02` (web concurrent refresh / `/reports` double refresh), `AUDIT-NEW-03` (mobile startup token loss), `AUDIT-NEW-04` (dropped invite token), `AUDIT-NEW-05` (reset timing), and `AUDIT-NEW-06` (plaintext SMTP). |
| **Core Fleet Ops (Web/API)** | Strong (`8/10`) | Mostly | `E-01`–`E-08` real DB/API/UI flows verified (`151` local tests + CI `phase-e-fleet-ops`). Affected by `AUDIT-NEW-02` session race on multi-call pages. |
| **Mapping, PostGIS & Live Tracking** | Strong (`8.5/10`) | Technically ready *(Owner sign-off pending)* | MapLibre GL JS, PostGIS GiST, WS tenant isolation, `C-14`–`C-20` verified. `AUDIT-NEW-17` geofence alert atomicity minor gap; 5k-vehicle scale (`L-03`) & WS storm (`L-04`) unbenchmarked. |
| **GPS / IoT Hardware Integrations** | Partial (`5/10`) | Webhooks only | `SIMULATOR`, `GENERIC_WEBHOOK`, `THIRD_PARTY_WEBHOOK` verified (`D-08`). `TCP`/`UDP`/`MQTT`/`HTTP_POLL`, Samsara (`D-04`), Geotab (`D-05`), and physical hardware (`D-06`) remain `BLOCKED`. |
| **Documents & Malware Protection** | Partial (`6/10`) | **No** *(until `F-05`)* | SigV4 S3/MinIO & magic-byte checks verified (`F-01`–`F-03`), **but** uploads stay fail-closed `QUARANTINED` (`403`) until live ClamAV (`F-05`) runs. `AUDIT-NEW-13` & `AUDIT-NEW-16` open. |
| **AI Fleet Assistant** | Good (`7/10`) | Deterministic only | Strong RBAC tool allowlist & guardrails. External `AI_API_KEY` (`H-01`) absent, so runs `deterministic_tool` only. `AUDIT-NEW-15` minor cleanup. |
| **Reports & Exports** | Partial (`6/10`) | **No** *(large fleets)* | `I-01`–`I-04` verified, **but** `AUDIT-NEW-08` exposes inline fake-async export jobs, `COMPLETED` with `storageKey: null`, unreachable `cancelJob()`, no 24h S3 reaper, and unbounded `findMany` RAM buffering. |
| **Mobile App (`apps/mobile`)** | Early (`3/10`) | **No** | 8 screens + SecureStore exist (`tsc` passes), **but** `AUDIT-NEW-03` (logout bug), `AUDIT-NEW-10` (volatile unwired queue, `0` tests), and `J-02`–`J-05` remain open. |
| **Notifications, Billing & Super Admin** | Early (`4.5/10`) | **No** | `K-02` RLS saved (`AUDIT-NEW-07` unwired), `K-03` read-only `/admin` works, `K-01` plaintext SMTP `BLOCKED`, `K-04` billing missing (`AUDIT-NEW-09` unenforced trial/status/retention). |
| **Testing, Scale & Accessibility** | Early (`3.5/10`) | **No** | Strong unit/integration suites; **missing** Playwright E2E (`L-01`), measured load (`L-02`), 5k spatial (`L-03`), WS storm (`L-04`), `axe-core` (`L-05`). |
| **DevOps, Containers & Supply Chain** | Partial (`5.5/10`) | **No** | Non-root Dockerfiles, `/metrics` fail-closed, atomic Lua throttling, strict `M-01` drill. **Missing:** pruned prod images & readiness healthchecks (`AUDIT-NEW-11`), CI `permissions`/SHA-pins/Docker builds (`AUDIT-NEW-12`), Trivy + external pentest + `3` high CVEs (`M-05`), staging rollout (`M-06`). |

---

## 2. Hard Go-Live Blockers (Must Close Before Customer Launch)

1. **`AUDIT-NEW-01`** — Atomic single-use token consumption (prevent TOCTOU replay).
2. **`AUDIT-NEW-02` & `AUDIT-NEW-03`** — Web & mobile concurrent/startup refresh-token rotation bugs.
3. **`AUDIT-NEW-04` & `AUDIT-NEW-06` + `K-01`** — TLS/AUTH SMTP relay + invitation delivery wired end-to-end.
4. **`F-05`** — Live ClamAV daemon + verified EICAR quarantine test (plus prod S3/R2 bucket).
5. **`M-05`** — Triage/remediate `3` high advisories (`tar`, `image-size`, `postcss`), pinned Trivy scan, and external OWASP API Top-10 pentest.
6. **`AUDIT-NEW-08`** — Real BullMQ-backed bounded-RAM report exports + honest status + S3 cleanup.
7. **`L-01` + `L-02`–`L-04` + `L-05`** — Full Playwright E2E, measured load/spatial/WS benchmarks, and accessibility pass.
8. **`M-06`** — Provisioned cloud staging rollout, TLS, secret manager/KMS, off-host encrypted backups, and executed rollback drill.
9. **Commercial Scope Gates (if promised at launch):** `D-04`–`D-06` (OEM/hardware), `K-04`/`AUDIT-NEW-09` (billing & subscription enforcement), `H-01` (live LLM key), `J-01`–`J-05` (mobile).
