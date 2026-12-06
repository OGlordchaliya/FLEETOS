# FleetOS — Remediation & Completion Roadmap

Ordered strictly per Part 17 execution sequence:

1. **Repository Audit & CI Failure Investigation** *(Complete — Identified & fixed `prisma:seed` ESM `require.main` crash, `?schema=` URI handling in DB scripts, and LF script endings via `.gitattributes`; verified in CI `47531384409`.)*
2. **Phase B Security Corrections (`SECURITY DEFINER` Boundary, Dual-Role `fleetos_auth` Separation, Ephemeral CI Credentials & Strict Config)** *(Complete & Unit-Tested; `migration 0006` + `fleetos_auth` CI verification executing on push.)*
3. **GPS Webhook Raw-Body Capture, Exact-Byte HMAC & Atomic `webhook_receipts` Transaction** *(Complete & Unit/HTTP-Tested; live PostgreSQL rollback & replay test queued on push.)*
4. **Phase B PostgreSQL 25-Table RLS Live Verification** *(25-table suite verified `success` in CI Run `47532646302` on `6cf0d97`; 7-test expanded `0006` dual-role & atomic webhook suite executing in CI on push.)*
5. **Phase B Acceptance Gate Review** *(Awaiting confirmation of final `0006` CI run completion + user confirmation before starting Phase C.)*
6. **Phase C — Real MapLibre GL JS Map & PostGIS Spatial Completion** *(Not Started — Blocked Until Phase B Gate & Approval)*
7. **Phase D/GPS — Commercial GPS Vendor Adapters & Redis/BullMQ Background Workers** *(OEM Connectors Require Vendor Docs & Credentials)*
8. **Phase E/F — Core Fleet Workflow Verification & Private Object Storage (MinIO/S3)**
9. **Phase G–K — Auth `logout-all`, Web Dashboard Completion, Mobile Offline Sync & Builds, AI LLM Tool-Calling, Notifications/SMTP, Subscriptions & Super Admin**
10. **Phase L/M — Playwright E2E, Load/Performance, Backup/Restore Execution & Production Readiness**
