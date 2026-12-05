# FleetOS — Security Review

**Review Date:** 2026-12-05

## 1. Confirmed Critical & High Security Findings

1. **[CRITICAL — REMEDIATED IN CODE, PENDING LIVE DB RUN] Fail-Open PostgreSQL RLS Policies (`migrations/20261205000001..003`)**
   - **Defect:** Prior migrations evaluated `COALESCE(current_setting('app.current_organization_id', true), '') = '' OR organization_id::text = current_setting('app.current_organization_id', true)`, omitted `FORCE ROW LEVEL SECURITY`, and only defined a superuser role (`fleetos`) which bypasses RLS.
   - **Implemented Phase B Fix:** Added `apps/api/prisma/migrations/20261205000004_harden_fail_closed_rls/migration.sql` which creates non-superuser `fleetos_app` (`NOSUPERUSER NOBYPASSRLS`), enables `FORCE ROW LEVEL SECURITY`, and enforces strict fail-closed `organization_id = NULLIF(current_setting('app.current_organization_id', true), '')::uuid` on all 19 core fleet/telemetry tables. Added narrow `PrismaService.runInSystemAuthTransaction(purpose, fn)` (`app.system_auth_context = 'fleetos_auth_lookup'`) exclusively for pre-tenant auth/session/invite/webhook lookups across the 5 identity/config tables (`organization_memberships`, `user_sessions`, `organization_invitations`, `integration_configs`, and null-org `audit_logs` inserts). Refactored `JwtAuthGuard`, `TenantContextGuard`, `AuditService`, `AuthService`, `OrganizationsService`, `GpsService`, and `TelemetryGateway` to eliminate raw `this.prisma.*` calls on RLS-protected tables.
   - **Remaining Runtime Verification:** Execute `20261205000004_harden_fail_closed_rls` and `apps/api/test/integration/tenant-rls.integration.spec.ts` against live PostgreSQL (`postgis/postgis:16-3.4` in CI or local Docker).
2. **[HIGH] Webhook HMAC Computed Over Re-Serialized JSON (`apps/api/src/gps/gps.controller.ts:143`)**
   - **Defect:** Uses `JSON.stringify(body)` instead of raw HTTP request bytes, breaking real vendor signatures and omitting replay timestamp checks.
   - **Fix (Phase E):** Enable `rawBody: true` in NestJS `NestFactory.create(AppModule, { rawBody: true })`, verify HMAC over exact `req.rawBody` bytes, and reject stale/replayed webhook timestamps.
3. **[HIGH] Document Storage Metadata-Only (`apps/api/src/documents/documents.service.ts`)**
   - **Defect:** Validates MIME strings in DTOs only without binary upload, magic-byte inspection, private S3/MinIO object storage, or malware scanning hooks.
   - **Fix (Phase F):** Implement `@aws-sdk/client-s3` (MinIO locally), magic-byte validation, private bucket streaming/presigned URLs, and AV scanner integration interface.
4. **[MEDIUM — PARTIALLY REMEDIATED IN PHASE B] Super Admin & Audit Boundaries (`apps/api/src/security/guards/tenant-context.guard.ts`)**
   - **Implemented:** `TenantContextGuard` now validates UUID format on `x-organization-id`, runs membership checks inside `runInTenantTransaction(targetOrganizationId, ...)`, and explicitly records `SUPER_ADMIN_TENANT_ACCESS` audit events when `isSuperAdmin` switches organizations via header.
   - **Remaining (Phase K):** Build a dedicated, isolated Super Admin API controller and console guarded by `SuperAdminGuard`.
5. **[MEDIUM] Dependency Advisories & Session Controls**
   - `POST /auth/logout-all` is missing (`AuthService.confirmPasswordReset` revokes all sessions, but users cannot manually revoke all sessions).
   - Transitive `next`/`expo` `npm audit` findings remain tracked.
