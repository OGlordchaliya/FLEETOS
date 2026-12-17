# FleetOS — Cross-Phase Dependency Matrix

**Date:** 2026-12-17  
**Baseline:** `main` @ `3ca189d`

---

## 1. Phase-to-Phase Dependency Map

| Target Phase / Item | Depends On (Internal) | Depends On (External) | Blocking Impact If Unresolved |
|---|---|---|---|
| **Phase B** (`B-01`–`B-12`) | Phase A (`A-05`) | Local Docker optional (`B-12` accepted risk; CI PostGIS runs live) | Gate for all tenant data, spatial, queue, document, report, and AI phases (**met in CI**). |
| **Phase C** (`C-01`–`C-21`) | Phase B | Explicit Project Owner signature (`ACCEPTED` pending) | Technically complete & CI-verified; owner acceptance record still open. |
| **Phase D Stage 1** (`D-01`–`D-03`, `D-07`, `ST1-*`, `D1-AUDIT-*`) | Phases B & C | None | Complete foundation for async telemetry, offline sweeps, dead-letters, and `AUDIT-NEW-08` export jobs. |
| **Phase D Stage 2** (`D-04`, `D-05`, `D-06`) | Stage 1 + `D-08` | Samsara API docs/token (`D-04`), MyGeotab docs/account (`D-05`), physical GPS model/firmware/captures (`D-06`) + **explicit Stage 2 authorization** | Blocks real OEM & physical tracker ingestion (webhook/simulator remain operational). |
| **Phase E** (`E-01`–`E-08`) | Phases A–B | None | Verified in CI; provides core entities for F/H/I/J/L. |
| **Phase F** (`F-01`–`F-05`, `AUDIT-NEW-13`, `AUDIT-NEW-16`) | Phases B, D-S1 | Production S3/R2 bucket (`F-01`), **ClamAV daemon (`F-05`)** | Uploads remain fail-closed `QUARANTINED` (`403`) until `F-05` runs live. |
| **Phase G** (`G-01`–`G-04`, `AUDIT-NEW-01`–`03`) | Phase A, B | Live SMTP (`K-01`) for emailed verification/reset E2E | `AUDIT-NEW-01`–`03` should close **before** Playwright E2E (`L-01`) and customer launch. |
| **Phase H** (`H-01`–`H-05`, `AUDIT-NEW-15`) | Phases B, E, F | **`AI_API_KEY` (`H-01`)** | Runs honest `deterministic_tool` mode until LLM credentials are provisioned. |
| **Phase I** (`I-01`–`I-05`, `AUDIT-NEW-08`) | Phases E, F (S3), D-S1 (BullMQ) | Target benchmark stack (`I-05` 50k-row RAM) | `AUDIT-NEW-08` blocks safe large-fleet async report exports and accurate `COMPLETED` status. |
| **Phase J** (`J-01`–`J-05`, `AUDIT-NEW-03`, `AUDIT-NEW-10`) | Phases A, C, E, F, G, K (`J-03` push) | AsyncStorage/SQLite, Expo/EAS account, FCM/APNs creds, physical device/sim | Mobile remains a typechecked prototype until `J-01`–`J-05` + `AUDIT-NEW-03`/`10` complete. |
| **Phase K** (`K-01`–`K-06`, `AUDIT-NEW-04`–`07`, `AUDIT-NEW-09`) | Phases A, B, G | **SMTP relay/creds (`K-01`)**, **Payment sandbox (`K-04`)**, push creds (`J-03`) | `AUDIT-NEW-04` + `AUDIT-NEW-06` block real onboarding invites & password resets; `AUDIT-NEW-07` blocks user notification prefs; `AUDIT-NEW-09` blocks SaaS trial/suspension enforcement. |
| **Phase L** (`L-01`–`L-05`) | Phases C–K (especially `AUDIT-NEW-01`–`04`) | Running API+PG+Redis+Next stack; staging perf env | Gates regression safety, spatial/WS scale proof, and accessibility sign-off. |
| **Phase M** (`M-01`–`M-06`, `AUDIT-NEW-11`–`12`) | Phases A–L | **Cloud staging env (`M-06`)**, **Trivy + external pentest (`M-05`)**, `next@16`/Expo upgrade window | Hard release gate (`NO-GO` until `M-05` + `M-06` + P0/P1 items close). |

---

## 2. Specific Issue-Level Dependency Chains

1. **Invitation & Account-Recovery Chain:**  
   `AUDIT-NEW-01` (atomic tokens) + `AUDIT-NEW-06` (TLS/AUTH SMTP) → `AUDIT-NEW-04` (wire invitations + `/users` actions) + `AUDIT-NEW-05` (async reset) → `K-01` (live SMTP/Mailpit) → `A-02` + `K-06` (real token E2E) → `L-01`.
2. **Notification Preference Chain:**  
   `AUDIT-NEW-06` (SMTP) + `J-03` (push tokens) → `AUDIT-NEW-07` (wire `meetsMinimumPriority` into alert dispatcher) → `K-02` full end-to-end delivery.
3. **Async Large-Report Chain:**  
   `D-01` (BullMQ) + `F-01` (S3/MinIO) → `AUDIT-NEW-08` (chunked SQL + real BullMQ job + honest S3 status + 24h artifact reaper) → `I-05` (live S3 job + 50k-row RAM benchmark).
4. **Session Stability Chain:**  
   `AUDIT-NEW-02` (web mutex + fix `/reports` double refresh + `BroadcastChannel` coordination) + `AUDIT-NEW-03` (mobile `hydrate` rotation callback + mutex) → `G-03` multi-tab E2E (`L-01`) & mobile stability.
5. **Container & Supply-Chain Chain:**  
   `AUDIT-NEW-11` (pruned `node_modules` + readiness/service healthchecks) → `AUDIT-NEW-12` (CI `permissions`, SHA-pinned actions, `docker compose config`, `docker build`) → `M-05` (Trivy image scan + dependency major upgrades + external pentest) → `M-06` (staging rollout & rollback drill).
6. **Hardware / OEM Chain:**  
   Project Owner hardware spec ([REMAINING_QUALIFICATIONS.md](./REMAINING_QUALIFICATIONS.md) §2) / OEM sandbox credentials + Stage 2 authorization → `D-04` / `D-05` / `D-06`.
7. **Subscription / Billing Chain:**  
   Payment gateway credentials (`K-04`) + Product policy decision → `AUDIT-NEW-09` (enforce `status`, `trialEndsAt`, `telemetryRetentionDays`, feature flags) → billing webhooks + portal.
