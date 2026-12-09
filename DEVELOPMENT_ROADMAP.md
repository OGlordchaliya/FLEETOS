# FleetOS — Remediation & Completion Roadmap

Ordered strictly per Part 17 execution sequence and tracked permanently in [MASTER_ISSUE_REGISTER.md](./MASTER_ISSUE_REGISTER.md):

1. **Phase A — Foundation & Strict Monorepo Baseline (`A-01`–`A-05`)** — *Complete & Baseline Tested (`A-02` full live DB/SMTP flow finishes in Phases G/K).*
2. **Phase B — Fail-Closed RLS (`25` Tables), Dual-Role Separation (`0006`) & Webhook Security (`B-01`–`B-12`)** — *Verified Green in CI Run `47751458291` (`4f9e9bc`, 2026-12-07).*
3. **Phase C — Real MapLibre GL JS Map & PostGIS Spatial Infrastructure (`C-01`–`C-21`)** — *Implemented (`C-01`–`C-21`), Unit-Tested (`79 passed | 10 skipped` Vitest across `26` files; `10` DB specs skipped locally without Docker/Postgres — **NOT VERIFIED locally**), Browser-Tested (`npm run smoke:maplibre`: external OSM `71/71` + fixture PNG `55/55`), and CI-Verified in Run `48230297702` (`69bc647`, 2026-12-09, Steps `1`–`14` & `26`–`29` `success` including live `postgis/postgis:16-3.4` Step `14`; preserving `47760108660`, `47761210055`, `47834134287`, `47885274664`, `48096585128`, `48105265051`, `48111215184`, `48114259825`, `48120131310`, `48122182743`) — **`PHASE C READY FOR PROJECT OWNER ACCEPTANCE — AWAITING EXPLICIT APPROVAL.`**.*
4. **Phase D — Redis/BullMQ Background Workers & Commercial OEM GPS Adapters (`D-01`–`D-07`)** — *Not Started (Blocked until Phase C Acceptance Gate & explicit user approval).*
5. **Phase E/F — Core Fleet Workflow DB Integration & Private S3/MinIO Storage (`E-01`–`E-08`, `F-01`–`F-05`)**
6. **Phase G–K — Auth Completeness (`logout-all`), AI LLM Tool-Calling, PDF Reporting, Mobile Offline Sync, SMTP/Notifications & Super Admin (`G-01`–`K-06`)**
7. **Phase L/M — Playwright E2E, Load Testing, Backup/Restore Drill & Production Readiness (`L-01`–`M-06`)**
