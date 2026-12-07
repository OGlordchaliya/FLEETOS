# FleetOS — Remediation & Completion Roadmap

Ordered strictly per Part 17 execution sequence and tracked permanently in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md):

1. **Phase A — Foundation & Strict Monorepo Baseline (`A-01`–`A-05`)** — *Complete & Baseline Tested (`A-02` full live DB/SMTP flow finishes in Phases G/K).*
2. **Phase B — Fail-Closed RLS (`25` Tables), Dual-Role Separation (`0006`) & Webhook Security (`B-01`–`B-12`)** — *Verified Green in CI Run `47751458291` (`4f9e9bc`, 2026-12-07).*
3. **Phase C — Real MapLibre GL JS Map & PostGIS Spatial Infrastructure (`C-01`–`C-13`)** — *Implemented & unit/component-tested locally (`65` tests passing); live PostGIS migration (`0007`), GiST index verification, and spatial DB integration suite queued for CI on push before Phase C Gate sign-off.*
4. **Phase D — Redis/BullMQ Background Workers & Commercial OEM GPS Adapters (`D-01`–`D-07`)** — *Not Started (Blocked until Phase C Acceptance Gate & explicit user approval).*
5. **Phase E/F — Core Fleet Workflow DB Integration & Private S3/MinIO Storage (`E-01`–`E-08`, `F-01`–`F-05`)**
6. **Phase G–K — Auth Completeness (`logout-all`), AI LLM Tool-Calling, PDF Reporting, Mobile Offline Sync, SMTP/Notifications & Super Admin (`G-01`–`K-06`)**
7. **Phase L/M — Playwright E2E, Load Testing, Backup/Restore Drill & Production Readiness (`L-01`–`M-06`)**
