# Changelog

All notable changes to FleetOS will be documented in this file.

## [0.2.0-phase2] - 2026-12-05
### Added
- Expanded `@fleetos/shared-types` with 10-role RBAC matrix (`PermissionCode`, `ROLE_PERMISSIONS`), `AuthContext`, `TenantContext`, discriminated union `ApiResult<T>`, and typed auth/audit DTO contracts.
- Implemented Prisma PostgreSQL schema (`User`, `Organization`, `Role`, `Permission`, `RolePermission`, `OrganizationMembership`, `UserSession`, `AuthToken`, `AuditLog`), initial SQL migration with PostgreSQL RLS policies, RBAC seed script, and `PrismaService.runInTenantTransaction`.
- Implemented Argon2id `PasswordService`, AES-256-GCM + RFC 6238 TOTP `EncryptionService`, `AllExceptionsFilter`, global `ThrottlerGuard`, `JwtAuthGuard`, `TenantContextGuard`, `PermissionsGuard`, `AuditService`, `AuthModule`, `OrganizationsModule`, and `/api/v1/health/ready`.
- Added 6 Vitest security/unit test suites (21 total passing tests across `apps/api`).

## [0.1.0-phase1] - 2026-12-02
### Added
- Initialized FleetOS documentation suite (`README.md`, `PROJECT_PLAN.md`, `ARCHITECTURE.md`, `DATABASE_SCHEMA.md`, `SECURITY.md`, `GPS_INTEGRATION.md`, `API_DOCUMENTATION.md`, `DEPLOYMENT.md`, `TESTING.md`, `TODO.md`).
- Scaffolded Phase 1 monorepo foundation, workspace configurations, `.env.example`, and `docker-compose.yml`.
