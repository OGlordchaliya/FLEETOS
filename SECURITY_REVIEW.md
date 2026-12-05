# FleetOS — Security Review

**Review Date:** 2026-12-05

## 1. Phase B Security Remediations

### 1.1 Fail-Open RLS Policies Eliminated (`migrations/20261205000001..003` -> `000004` & `000005`)
- **Prior Defect:** Migrations `001`–`003` allowed rows through whenever `current_setting('app.current_organization_id', true)` was empty (`COALESCE(...) = ''`), omitted `FORCE ROW LEVEL SECURITY`, and left runtime connections on the schema superuser (`fleetos`). A follow-up draft also relied on a user-settable GUC (`app.system_auth_context`) for auth lookups.
- **Implemented Remediation:**
  - `apps/api/prisma/migrations/20261205000004_harden_fail_closed_rls/migration.sql` & `20261205000005_gps_webhook_replay_protection/migration.sql` enforce `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on all 25 tenant-scoped tables.
  - Added immutable helper `public.fn_current_tenant_id()` which validates UUID syntax before casting `app.current_organization_id`, ensuring missing, empty, OR malformed tenant contexts evaluate to `NULL` (returning 0 rows on reads and blocking inserts via `WITH CHECK`).
  - Removed the user-settable `app.system_auth_context` GUC bypass and `PrismaService.runInSystemAuthTransaction` completely.
  - All 20 core fleet, telemetry, and webhook-receipt tables (`subscriptions`, `vehicles`, `drivers`, `vehicle_assignments`, `routes`, `trips`, `trip_events`, `fuel_records`, `maintenance_schedules`, `maintenance_records`, `documents`, `alerts`, `notifications`, `gps_devices`, `vehicle_locations`, `telemetry_events`, `geofences`, `geofence_vehicles`, `geofence_events`, `webhook_receipts`) enforce strict zero-exception tenant isolation.

### 1.2 Audited System-Auth Boundary (`SECURITY DEFINER` + Dedicated `NOLOGIN` Role)
Every caller of the legacy `runInSystemAuthTransaction` helper was audited:
- **Eliminated completely (`3` operations):** `AuthService.register` now sets `app.current_organization_id` transaction-locally right after creating the `Organization` and runs all child inserts under normal tenant RLS; `AuthService.confirmEmailVerification` and `AuthService.confirmPasswordReset` run `auth_tokens`/`users` updates in normal `$transaction` + targeted helper calls.
- **Converted to narrow `SECURITY DEFINER` boundary functions (`9` functions):** Owned by `NOLOGIN` role `fleetos_auth_definer` (`NOSUPERUSER NOBYPASSRLS`), pinned with `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`, and `GRANT EXECUTE ... TO fleetos_app`:
  1. `fn_auth_get_session_by_id(p_session_id, p_user_id)` — `JwtAuthGuard` / `TelemetryGateway` active session lookup requiring matching session & user UUIDs.
  2. `fn_auth_find_session_by_refresh_hash(p_refresh_token_hash)` — opaque SHA-256 refresh token lookup.
  3. `fn_auth_list_user_memberships(p_user_id)` — active memberships & permissions for `login` / `getMe` scoped to one `user_id`.
  4. `fn_auth_revoke_session(p_session_id, p_user_id)` — single session revocation (`logout`).
  5. `fn_auth_revoke_all_user_sessions(p_user_id)` — refresh reuse detection & password reset revocation.
  6. `fn_auth_switch_session_org(p_session_id, p_user_id, p_target_organization_id)` — atomically checks active membership and non-suspended target org in SQL before switching `user_sessions.active_organization_id`.
  7. `fn_auth_find_invitation_by_token_hash(p_token_hash)` — SHA-256 invite lookup before `runInTenantTransaction` writes membership.
  8. `fn_gps_resolve_active_webhook_config(p_config_id)` — resolves one active webhook integration config (`credentials_encrypted` remains AES-256-GCM ciphertext).
  9. `fn_audit_insert_system_log(...)` — inserts `audit_logs` strictly with `organization_id = NULL` (`fleetos_auth_definer` has zero `SELECT` permission on `audit_logs`).
- **Security Properties & Documented Limitations:**
  - Setting any custom PostgreSQL GUC (`SELECT set_config('app.*', ...)`) grants **zero** privilege; `fleetos_app` has no membership in `fleetos_auth_definer` (`SET ROLE fleetos_auth_definer` fails); `fleetos_auth_definer` has zero SQL table grants on all 20 fleet/telemetry tables.
  - **Honest Limitation:** Because the single Node.js backend role (`fleetos_app`) holds `EXECUTE` grants on these 9 functions, an RCE or SQL-injection compromise inside the API process could invoke `fn_auth_list_user_memberships('<known-user-uuid>')` or `fn_auth_get_session_by_id(...)` for known UUIDs (though never dump fleet tables or bulk-scan sessions/invitations). Phase L/M infrastructure hardening recommends separating an auth/ingress connection pool (`fleetos_auth`) from tenant CRUD endpoints (`fleetos_app`) to revoke `EXECUTE` on lookup functions from tenant CRUD queries.

### 1.3 Credential Provisioning, Rotation & Runtime Fail-Closed Checks
- **No Hardcoded Passwords in Migrations:** Removed placeholder `PASSWORD '...'` from `migration 004`. `fleetos_app` is initialized `NOLOGIN` in migrations and provisioned/rotated out-of-band via `infra/scripts/provision-db-roles.sh` / `.ps1` using `FLEETOS_APP_DB_PASSWORD` (minimum 16 chars, rejects placeholder strings, bound cleanly via `psql -v app_password=...`).
- **Environment Separation & Rotation:** Development, CI (ephemeral random `openssl rand -hex 24` per job), staging, and production use distinct secrets and separate owner (`DATABASE_URL`) vs runtime (`APP_DATABASE_URL`) credentials. Rotation runs cleanly online via `provision-db-roles.sh` + secret manager rollout.
- **Startup Secret Enforcement (`apps/api/src/common/config/security.config.ts`):** Refuses startup in both `staging` and `production` (`NODE_ENV`) if `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, or `INTEGRATION_ENCRYPTION_KEY` are missing/placeholder, or if `JWT_ACCESS_SECRET === JWT_REFRESH_SECRET`.

### 1.4 GPS Webhook Raw-Body Capture, Exact-Byte HMAC & Replay Protection
- **Fixed:** `apps/api/src/main.ts` configures `NestFactory.create(AppModule, { rawBody: true })` and mounts `/api/v1/gps/webhooks` with `json({ limit: '256kb', verify: captureRawRequestBody })`.
- `apps/api/src/gps/gps.controller.ts` requires non-empty `req.rawBody` (`Buffer`) and never falls back to `JSON.stringify(body)`.
- `apps/api/src/gps/adapters/gps-provider-adapter.interface.ts` & `apps/api/src/gps/gps.service.ts` implement adapter-specific timestamp-bound HMAC-SHA256 verification (`timingSafeEqual` on 32-byte digests over `${timestamp}.${rawBody}` for `GENERIC_WEBHOOK` and `v1:${timestamp}:${rawBody}` for `THIRD_PARTY_WEBHOOK`), enforce a `±300s` replay window (`+60s` clock skew), persist unique replay receipts in tenant-scoped `webhook_receipts` (`P2002` rejects replayed requests), disallow `SIMULATOR` on inbound webhooks, enforce `256 KB` / `500`-item bounds, and emit secret-free audit logs (`GPS_WEBHOOK_AUTH_FAILED`, `GPS_WEBHOOK_REPLAY_DETECTED`, `GPS_WEBHOOK_INGESTED`).

---

## 2. Remaining Security Items (Phases F–M)
- **Document Binary Storage (`Phase F`):** `DocumentsService` validates metadata/MIME/10MB limit only; S3/MinIO private buckets, magic-byte inspection, and AV scan hooks remain unimplemented.
- **Session Management (`Phase G`):** `POST /auth/logout-all` and user session UI remain unimplemented.
- **Super Admin Isolation (`Phase K`):** `TenantContextGuard` audits `SUPER_ADMIN_TENANT_ACCESS`; dedicated `SuperAdminGuard` & Super Admin console routes remain unimplemented.
- **Live PostgreSQL Execution:** Locally blocked (`docker`/`psql` absent on host); baseline RLS & `SECURITY DEFINER` checks verified in GitHub Actions CI run `47531384409` (`postgis/postgis:16-3.4`) and expanded to all 25 tables in `tenant-rls.integration.spec.ts`.
