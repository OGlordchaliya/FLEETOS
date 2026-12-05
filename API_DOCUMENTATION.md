# FleetOS — API Documentation

- **Base URL (Local):** `http://localhost:4000/api/v1`
- **OpenAPI / Swagger UI:** Configured in `apps/api/src/main.ts` at `/api/docs` (currently blocked from production bundle build due to `apps/api/tsconfig.build.json` defect — see `PROJECT_AUDIT.md`).
- **WebSocket Namespace (Planned — Phase 5):** `/telemetry` (JWT-authenticated handshake, strict `org:<organizationId>` room isolation).

---

## 1. Currently Implemented Endpoints

| Method | Path | Auth | Status | Source |
|---|---|---|---|---|
| `GET` | `/api/v1/health` | Public | Implemented (unit tested) | `apps/api/src/health/health.controller.ts` |
| `GET` | `/api/v1/health/ready` | Public | Implemented (DB probe) | `apps/api/src/health/health.controller.ts` |
| `POST` | `/api/v1/auth/register` | Public (throttled) | Implemented (unit tested) | `apps/api/src/auth/auth.controller.ts` |
| `POST` | `/api/v1/auth/login` | Public (throttled) | Implemented (unit tested) | `apps/api/src/auth/auth.controller.ts` |
| `POST` | `/api/v1/auth/refresh` | Public (throttled) | Implemented (unit tested) | `apps/api/src/auth/auth.controller.ts` |
| `POST` | `/api/v1/auth/logout` | Bearer + Tenant | Implemented | `apps/api/src/auth/auth.controller.ts` |
| `POST` | `/api/v1/auth/mfa/setup` | Bearer + Tenant | Implemented | `apps/api/src/auth/auth.controller.ts` |
| `POST` | `/api/v1/auth/mfa/enable` | Bearer + Tenant | Implemented | `apps/api/src/auth/auth.controller.ts` |
| `GET` | `/api/v1/auth/me` | Bearer + Tenant | Implemented | `apps/api/src/auth/auth.controller.ts` |
| `POST` | `/api/v1/auth/email/verify/request` | Bearer + Tenant | Implemented | `apps/api/src/auth/auth.controller.ts` |
| `POST` | `/api/v1/auth/email/verify/confirm` | Public (throttled) | Implemented | `apps/api/src/auth/auth.controller.ts` |
| `POST` | `/api/v1/auth/password-reset/request` | Public (throttled) | Implemented | `apps/api/src/auth/auth.controller.ts` |
| `POST` | `/api/v1/auth/password-reset/confirm` | Public (throttled) | Implemented | `apps/api/src/auth/auth.controller.ts` |
| `GET` | `/api/v1/organizations/current` | `org:read` | Implemented | `apps/api/src/organizations/organizations.controller.ts` |
| `GET` | `/api/v1/organizations/entitlements` | `org:read` | Implemented | `apps/api/src/organizations/organizations.controller.ts` |
| `GET` | `/api/v1/organizations/members` | `users:read` | Implemented (RLS scoped) | `apps/api/src/organizations/organizations.controller.ts` |
| `GET`/`POST` | `/api/v1/organizations/invitations` | `users:read` / `users:manage` | Implemented (quota checked) | `apps/api/src/organizations/organizations.controller.ts` |
| `POST` | `/api/v1/organizations/invitations/accept` | Bearer + Tenant | Implemented | `apps/api/src/organizations/organizations.controller.ts` |
| `GET` | `/api/v1/organizations/audit-logs` | `audit:read` | Implemented (RLS scoped) | `apps/api/src/organizations/organizations.controller.ts` |
| `POST` | `/api/v1/organizations/switch` | Bearer + Membership | Implemented | `apps/api/src/organizations/organizations.controller.ts` |
| `GET` | `/api/v1/dashboard/summary` | `org:read` | Implemented (DB aggregate) | `apps/api/src/dashboard/dashboard.controller.ts` |
| `GET`/`POST`/`PATCH`/`DELETE` | `/api/v1/vehicles` (+ `assign-driver`) | `vehicles:read` / `vehicles:write` | Implemented (unit tested) | `apps/api/src/vehicles/vehicles.controller.ts` |
| `GET`/`POST`/`PATCH`/`DELETE` | `/api/v1/drivers` | `drivers:read` / `drivers:write` | Implemented (PII RBAC tested) | `apps/api/src/drivers/drivers.controller.ts` |
| `GET`/`POST`/`PATCH` | `/api/v1/routes`, `/api/v1/trips` | `trips:read` / `trips:write` | Implemented (state machine tested) | `apps/api/src/trips/trips.controller.ts` |
| `GET`/`POST` | `/api/v1/fuel`, `/api/v1/fuel/summary` | `fuel:read` / `fuel:write` | Implemented (math tested) | `apps/api/src/fuel/fuel.controller.ts` |
| `GET`/`POST` | `/api/v1/maintenance/schedules`, `/records` | `maintenance:read` / `maintenance:write` | Implemented (cost tested) | `apps/api/src/maintenance/maintenance.controller.ts` |
| `GET`/`POST`/`DELETE` | `/api/v1/documents` | `documents:read` / `documents:write` | Implemented (MIME/size tested) | `apps/api/src/documents/documents.controller.ts` |
| `GET`/`POST` | `/api/v1/alerts`, `/api/v1/alerts/:id/resolve` | `alerts:read` / `alerts:manage` | Implemented (dedup tested) | `apps/api/src/alerts/alerts.controller.ts` |
| `GET`/`POST`/`DELETE` | `/api/v1/geofences`, `/:id/vehicles`, `/events` | `geofences:read` / `geofences:write` | Implemented (spatial + anti-flap tested) | `apps/api/src/geofences/geofences.controller.ts` |
| `GET`/`POST` | `/api/v1/gps/providers`, `/integrations`, `/devices`, `/:id/pair` | `integrations:read` / `integrations:manage` | Implemented (encrypted creds + quota) | `apps/api/src/gps/gps.controller.ts` |
| `GET` | `/api/v1/gps/live`, `/vehicles/:vehicleId/history` | `telemetry:read` | Implemented (ONLINE/STALE/OFFLINE + sim badge) | `apps/api/src/gps/gps.controller.ts` |
| `POST` | `/api/v1/gps/simulator/tick` | `integrations:manage` (non-prod / explicit flag) | Implemented (`isSimulated: true`) | `apps/api/src/gps/gps.controller.ts` |
| `POST` | `/api/v1/gps/webhooks/:configId` | Public + HMAC-SHA256 signature | Implemented (verified timing-safe) | `apps/api/src/gps/gps.controller.ts` |
| `WS` | `/telemetry` (`telemetry:update`) | JWT Bearer + active session + org membership | Implemented (`org:<id>` room) | `apps/api/src/gps/telemetry.gateway.ts` |
| `GET` | `/api/v1/reports/:type` & `/export.csv` | `reports:read` / `reports:export` | Implemented (CSV formula-injection safe) | `apps/api/src/reports/reports.controller.ts` |
| `POST` | `/api/v1/ai/query` | `ai:query` | Implemented (controlled RBAC tools) | `apps/api/src/ai/ai.controller.ts` |

---

## 2. Planned API Domains (Phases 2–7)

- `/api/v1/auth` — Register, login, refresh, logout, TOTP MFA setup/verify, email verification, password reset
- `/api/v1/organizations` — Org profile, members, invitations, RBAC roles, subscription entitlements
- `/api/v1/dashboard` — Authorized DB-backed fleet KPIs and time-series metrics
- `/api/v1/vehicles` — Vehicle CRUD, archive, driver assignment, documents, compliance expiries
- `/api/v1/drivers` — Driver profiles (PII RBAC), licence tracking, assignments
- `/api/v1/routes` & `/api/v1/trips` — Route definitions, trip lifecycle state machine, distance & telemetry paths
- `/api/v1/geofences` — Circular/polygonal geofences (PostGIS), vehicle mapping, entry/exit history
- `/api/v1/fuel` — Fuel entries, source tagging, efficiency & monthly expenditure reports
- `/api/v1/maintenance` — Preventive schedules, odometer/date reminders, repair & cost records
- `/api/v1/documents` — Validated private uploads, presigned/authorized download streaming, expiry tracking
- `/api/v1/alerts` & `/api/v1/notifications` — Deduplicated alerts, acknowledgement/resolution, notification inbox
- `/api/v1/reports` & `/api/v1/analytics` — Date/tenant-filtered reports, CSV/PDF exports
- `/api/v1/integrations` & `/api/v1/gps` — Provider registry, 10-step device onboarding, webhook/telemetry ingestion
- `/api/v1/ai` — Controlled natural-language query router & confirmation-gated actions
- `/api/v1/billing` — Subscription plans, entitlements, payment records (when payment provider is configured)
