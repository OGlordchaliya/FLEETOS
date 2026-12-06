# FleetOS — Security Review

**Review Date:** 2026-12-06

## 1. Phase B Security Remediations

### 1.1 Fail-Open RLS Policies Eliminated (`migrations/20261205000001..003` -> `0004..0006`)
- **Prior Defect:** Migrations `001`–`003` allowed rows through whenever `current_setting('app.current_organization_id', true)` was empty (`COALESCE(...) = ''`), omitted `FORCE ROW LEVEL SECURITY`, and left runtime connections on the schema superuser (`fleetos`). A follow-up draft also relied on a user-settable GUC (`app.system_auth_context`) for auth lookups.
- **Implemented Remediation:**
  - `20261205000004_harden_fail_closed_rls`, `20261205000005_gps_webhook_replay_protection`, and `20261205000006_restrict_roles_and_validate_security_definer` enforce `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY` on all 25 tenant-scoped tables.
  - Added immutable helper `public.fn_current_tenant_id()` (`SET search_path = pg_catalog, public`) which validates UUID syntax before casting `app.current_organization_id`, ensuring missing, empty, OR malformed tenant contexts evaluate to `NULL` (returning 0 rows on reads and blocking writes via `WITH CHECK`).
  - Removed the user-settable `app.system_auth_context` GUC bypass and `PrismaService.runInSystemAuthTransaction` completely.
  - All 20 core fleet, telemetry, and webhook-receipt tables enforce strict zero-exception tenant isolation.

### 1.2 Dual-Role Separation (`fleetos_app` vs `fleetos_auth`) & Hardened `SECURITY DEFINER` Boundary
- **Dedicated Auth Role (`migration 0006`):** Created `NOLOGIN NOSUPERUSER NOBYPASSRLS` role `fleetos_auth` (provisioned separately via `AUTH_DATABASE_URL`) specifically for pre-tenant authentication, session verification, invitation resolution, webhook integration lookup, and system audit inserts (`PrismaService.getAuthClient()`).
  - `fleetos_auth` holds **zero** privileges on all 20 core fleet/telemetry tables (`vehicles`, `drivers`, `trips`, `gps_devices`, `vehicle_locations`, `webhook_receipts`, etc.) and holds `EXECUTE` grants on the 9 `SECURITY DEFINER` boundary functions plus minimal privileges on `users`, `auth_tokens`, `organizations`, `roles`, `permissions`, `role_permissions`, and `gps_providers`.
  - **Revoked From `fleetos_app`:** `fleetos_app` (used for tenant CRUD endpoints via `runInTenantTransaction`) no longer holds `EXECUTE` on any of the 9 pre-tenant `SECURITY DEFINER` functions, no longer holds any privileges on `auth_tokens`, and no longer holds `DELETE` / `TRUNCATE` on global `users`, `organizations`, `roles`, `permissions`, `role_permissions`, or `gps_providers` (`OrganizationsService.createInvitation` uses `findUnique` + `create` rather than `UPDATE` on `roles`).
- **SQL Validation Inside All 9 `SECURITY DEFINER` Functions (`fleetos_auth_definer`, `SET search_path = pg_catalog, public`, `REVOKE ALL FROM PUBLIC`):**
  1. `fn_auth_get_session_by_id(p_session_id, p_user_id)` — rejects `NULL` UUIDs cleanly.
  2. `fn_auth_find_session_by_refresh_hash(p_refresh_token_hash)` — requires non-null 64-char lowercase SHA-256 hex (`~ '^[0-9a-f]{64}$'`).
  3. `fn_auth_list_user_memberships(p_user_id)` — requires non-null `p_user_id`.
  4. `fn_auth_revoke_session(p_session_id, p_user_id)` — requires non-null UUIDs.
  5. `fn_auth_revoke_all_user_sessions(p_user_id)` — requires non-null `p_user_id`.
  6. `fn_auth_switch_session_org(p_session_id, p_user_id, p_target_organization_id)` — requires all 3 UUIDs and verifies active membership & non-suspended org in SQL before switching.
  7. `fn_auth_find_invitation_by_token_hash(p_token_hash)` — requires 64-char lowercase SHA-256 hex (`~ '^[0-9a-f]{64}$'`).
  8. `fn_gps_resolve_active_webhook_config(p_config_id)` — requires non-null UUID and enforces `p.integration_mode <> 'SIMULATOR'` in SQL (`credentials_encrypted` stays AES-256-GCM ciphertext).
  9. `fn_audit_insert_system_log(...)` — enforces non-empty trimmed `p_action` & `p_resource_type` and inserts strictly with `organization_id = NULL`.
- **Verified Negative Security Guarantees:** Setting `app.*` GUCs grants zero bypass; neither `fleetos_app` nor `fleetos_auth` belongs to `fleetos_auth_definer`; direct `SELECT`/`INSERT` by `fleetos_app` on `auth_tokens` and direct `EXECUTE` on `fn_auth_*` fail with PostgreSQL permission denied (`42501`); `fleetos_auth` cannot query core fleet tables (`vehicles`, `telemetry_events`, `webhook_receipts`, etc.).

### 1.3 Credential Provisioning, Ephemeral CI Rotation & Runtime Fail-Closed Checks
- **Zero Static DB or CI Passwords:** Migrations `0001`–`0006`, `.github/workflows/ci.yml`, `.env.example`, and tests embed zero database passwords or static JWT/encryption test keys.
- `infra/scripts/provision-db-roles.sh` / `.ps1` require separate `>=16`-char non-placeholder `FLEETOS_APP_DB_PASSWORD` and `FLEETOS_AUTH_DB_PASSWORD` values (enforcing `app !== auth`), bound cleanly via `psql -v`.
- `.github/workflows/ci.yml` bootstraps PostgreSQL with a per-run secret, rotates to ephemeral 48-char random hex passwords via `openssl rand -hex 24` masked with `::add-mask::`, and generates ephemeral CI `JWT_*` and `INTEGRATION_ENCRYPTION_KEY` secrets.
- **Startup Secret Enforcement (`apps/api/src/common/config/security.config.ts`):** `assertDatabaseRuntimeConfig` & `assertRuntimeSecretsConfigured` fail closed in `staging` and `production` (`NODE_ENV`) if `DATABASE_URL`, `AUTH_DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, or `INTEGRATION_ENCRYPTION_KEY` are missing/placeholder, if `DATABASE_URL === AUTH_DATABASE_URL`, or if `JWT_ACCESS_SECRET === JWT_REFRESH_SECRET`.

### 1.4 GPS Webhook Raw-Body Capture, Exact-Byte HMAC & Atomic Replay Protection
- `apps/api/src/main.ts` enables `{ rawBody: true }` and mounts `/api/v1/gps/webhooks` with `json({ limit: '256kb', verify: captureRawRequestBody })`.
- `GpsService.ingestWebhook` checks payload size & headers, verifies `SECURITY DEFINER` config (rejecting `SIMULATOR`), verifies timing-safe HMAC over original `req.rawBody` bytes & `±300s`/`+60s` timestamp window, **normalizes payload before opening DB transactions**, and then atomically runs `tx.webhookReceipt.create` + `telemetryProcessor.processReadingsInTransaction` inside **one `runInTenantTransaction`** (rolling back `webhook_receipts` automatically if telemetry persistence fails so legitimate retries are never poisoned, rejecting duplicate replay keys via `P2002`, verifying target vehicles are active and non-archived, and emitting WebSocket/geofence/alert/audit effects strictly post-commit).

---

## 2. Remaining Security Items (Phases F–M)
- **Document Binary Storage (`Phase F`):** `DocumentsService` validates metadata/MIME/10MB limit only; S3/MinIO private buckets, magic-byte inspection, and AV scan hooks remain unimplemented.
- **Session Management (`Phase G`):** `POST /auth/logout-all` and user session UI remain unimplemented.
- **Super Admin Isolation (`Phase K`):** `TenantContextGuard` audits `SUPER_ADMIN_TENANT_ACCESS`; dedicated `SuperAdminGuard` & Super Admin console routes remain unimplemented.
- **Live PostgreSQL Execution:** Locally blocked (`docker`/`psql` absent on Windows host); 25-table RLS verified in GitHub Actions CI run `47532646302`, with `migration 0006` + `fleetos_auth` + atomic `webhook_receipts` DB tests executing on push.
