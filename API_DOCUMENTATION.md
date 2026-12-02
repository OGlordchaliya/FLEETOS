# FleetOS — API Documentation

- **Base URL (Local):** `http://localhost:4000/api/v1`
- **OpenAPI / Swagger UI (Planned in Phase 3):** `http://localhost:4000/api/docs`
- **WebSocket Namespace (Planned in Phase 5):** `/telemetry` (authenticated via JWT handshake, joined strictly to `org:<organizationId>` room)

## Planned API Domains (`/api/v1/*`)

- `/auth` — Register, login, refresh, logout, MFA setup/verify, email verification, password reset
- `/organizations` — Org profile, members, invitations, roles, subscription entitlements
- `/dashboard` — Real-time DB-backed KPIs and chart series
- `/vehicles` — Vehicle CRUD, archive, driver assignment, documents, history
- `/drivers` — Driver CRUD, PII-protected profiles, licence compliance
- `/trips` & `/routes` — Route templates, trip lifecycle, actual vs. planned telemetry path
- `/geofences` — PostGIS polygon/circle zones, vehicle assignments, zone events
- `/fuel` — Fuel entries, source tagging, efficiency & monthly expense reports
- `/maintenance` — Schedules, odometer/time reminders, repair records, downtime
- `/alerts` & `/notifications` — Alert rules, acknowledgement/resolution, notification inbox
- `/reports` & `/analytics` — Filtered queries, CSV & PDF generation jobs
- `/integrations` & `/gps` — 10-step onboarding, provider registry, device pairing, telemetry ingest
- `/ai` — Controlled natural-language fleet queries & confirmation-gated actions
- `/health` — Liveness & readiness checks (DB + Redis)
