# FleetOS — Remediation & Completion Roadmap

Ordered strictly per Part 17 execution sequence and tracked permanently in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md):

1. **Phase A — Foundation & Strict Monorepo Baseline (`A-01`–`A-05`)** — *Complete & Baseline Tested (`A-02` full live DB/SMTP flow finishes in Phases G/K).*
2. **Phase B — Fail-Closed RLS (`25` Tables), Dual-Role Separation (`0006`) & Webhook Security (`B-01`–`B-12`)** — *Verified Green in CI Run `47751458291` (`4f9e9bc`, 2026-12-07).*
3. **Phase C — Real MapLibre GL JS Map & PostGIS Spatial Infrastructure (`C-01`–`C-21`)** — *Verified Green & Accepted (`69bc647` / `aa27287`, CI Runs `48230297702` & `48235066648`, 2026-12-09).*
4. **Phase D — GPS Ingestion & Processing Infrastructure (`D-01`–`D-07`):**
   - **Stage 1 (Infrastructure Foundation — `D-01`, `D-02`, `D-03`, `D-07`):** *Implemented & CI-Verified (`544c264`, CI Run `48241060281`, `postgis/postgis:16-3.4` + `redis:7-alpine`, 2026-12-09).* Local Vitest `87 passed | 13 skipped` (`13` DB/Redis integration specs skipped locally without Docker/Postgres/Redis).
   - **Stage 2+ (Commercial OEM & Physical Hardware Adapters — `D-04`, `D-05`, `D-06`):** **`BLOCKED` / Not Started** *(Awaiting finalized physical hardware protocol docs, OEM sandbox credentials, and explicit Project Owner authorization).*
5. **Phase E/F — Core Fleet Workflow DB Integration & Private S3/MinIO Storage (`E-01`–`E-08`, `F-01`–`F-05`)**
6. **Phase G–K — Auth Completeness (`logout-all`), AI LLM Tool-Calling, PDF Reporting, Mobile Offline Sync, SMTP/Notifications & Super Admin (`G-01`–`K-06`)**
7. **Phase L/M — Playwright E2E, Load Testing, Backup/Restore Drill & Production Readiness (`L-01`–`M-06`)**
