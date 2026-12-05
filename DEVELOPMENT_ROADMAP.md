# FleetOS — Remediation & Completion Roadmap

Ordered strictly per Part 17 execution sequence:

1. **Repository Audit & CI Failure Investigation** *(Complete — Identified & fixed `prisma:seed` ESM `require.main` crash, `?schema=` URI handling in DB scripts, and LF script endings via `.gitattributes`.)*
2. **Phase B Security Corrections (`SECURITY DEFINER` Boundary, Password-Free Provisioning & Strict Config)** *(Complete & Tested)*
3. **GPS Webhook Raw-Body Capture, Exact-Byte HMAC & Replay Protection** *(Complete & Tested)*
4. **Phase B PostgreSQL 25-Table RLS Live Verification** *(6-table RLS suite passed in CI `47531384409`; expanded 25-table read/write/update/delete/insert + privilege negative suite executing in CI on push)*
5. **Phase B Acceptance Gate Review** *(Awaiting confirmation of 25-table CI run completion + user approval before starting Phase C)*
6. **Phase C — Real MapLibre GL JS Map & PostGIS Spatial Completion** *(Not Started — Blocked Until Phase B Gate & Approval)*
7. **Phase D/GPS — Commercial GPS Vendor Adapters & Redis/BullMQ Background Workers** *(OEM Connectors Require Vendor Docs & Credentials)*
8. **Phase E/F — Core Fleet Workflow Verification & Private Object Storage (MinIO/S3)**
9. **Phase G–K — Auth `logout-all`, Web Dashboard Completion, Mobile Offline Sync & Builds, AI LLM Tool-Calling, Notifications/SMTP, Subscriptions & Super Admin**
10. **Phase L/M — Playwright E2E, Load/Performance, Backup/Restore Execution & Production Readiness**
