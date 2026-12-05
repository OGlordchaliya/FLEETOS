# FleetOS — Remediation & Completion Roadmap

Ordered strictly per Part 17 execution sequence:

1. **Repository Audit & Gap Reassessment** *(Completed)*
2. **Phase B Security Corrections (`SECURITY DEFINER` Boundary, Password-Free Provisioning & Strict Config)** *(Implemented & Unit-Tested)*
3. **Phase B PostgreSQL & RLS Live Verification** *(Test Suite & CI Provisioning Implemented; Blocked Locally by Missing Docker/PostgreSQL)*
4. **GPS Webhook Raw-Body Capture, Exact-Byte HMAC & Replay Protection** *(Implemented & Verified in HTTP/Unit Tests; Live DB `webhook_receipts` Run Awaits Postgres)*
5. **Phase B Acceptance Gate Review** *(Code/Build/Unit/HTTP Complete; Live PostgreSQL RLS Gate Pending Postgres/CI Execution — Do Not Start Phase C Until Verified)*
6. **Phase C — Real MapLibre GL JS Map & PostGIS Spatial Completion** *(Blocked Until Phase B DB Gate Passes)*
7. **Phase D/GPS — Commercial GPS Vendor Adapters & Redis/BullMQ Background Workers** *(OEM Connectors Require Vendor Docs & Credentials)*
8. **Phase E/F — Core Fleet Workflow Verification & Private Object Storage (MinIO/S3)**
9. **Phase G/I/J/K — Auth Completion (`logout-all`), Web Dashboard Completion, Mobile Offline Sync & Builds, AI LLM Tool-Calling, Notifications/SMTP, Subscriptions & Super Admin**
10. **Phase L/M — Playwright E2E, Load/Performance, Backup/Restore Execution & Production Readiness Assessment**
