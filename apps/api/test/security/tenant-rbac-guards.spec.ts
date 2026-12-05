import { ExecutionContext, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { MembershipStatus, OrganizationStatus, RoleCode, UserStatus } from '@prisma/client';
import { PermissionCode, Role } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { getSecurityConfig } from '../../src/common/config/security.config';
import { PrismaService } from '../../src/prisma/prisma.service';
import { JwtAuthGuard } from '../../src/security/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../src/security/guards/permissions.guard';
import { TenantContextGuard } from '../../src/security/guards/tenant-context.guard';
import type { AuthenticatedExpressRequest } from '../../src/security/types/authenticated-request.type';

function createMockContext(request: Partial<AuthenticatedExpressRequest>): ExecutionContext {
  const handler = () => undefined;
  class DummyController {}
  return {
    getHandler: () => handler,
    getClass: () => DummyController,
    switchToHttp: () => ({
      getRequest: () => request,
    }),
  } as unknown as ExecutionContext;
}

describe('Security Guards (JWT, Tenant Isolation, RBAC)', () => {
  it('JwtAuthGuard rejects missing Bearer token and revoked sessions', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const jwtService = new JwtService();
    const findSession = vi.fn().mockResolvedValue({
      id: 'sess-1',
      userId: 'user-1',
      activeOrganizationId: 'org-1',
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: new Date(), // revoked!
      user: {
        id: 'user-1',
        email: 'u@example.com',
        status: UserStatus.ACTIVE,
        isPlatformSuperAdmin: false,
      },
    });
    const runInSystemAuthTransaction = vi.fn((_purpose: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ userSession: { findUnique: findSession } }),
    );
    const prisma = {
      runInSystemAuthTransaction,
    } as unknown as PrismaService;

    const guard = new JwtAuthGuard(reflector, jwtService, prisma);

    await expect(guard.canActivate(createMockContext({ headers: {} }))).rejects.toThrow(
      UnauthorizedException,
    );

    const token = await jwtService.signAsync(
      {
        sub: 'user-1',
        sid: 'sess-1',
        orgId: 'org-1',
        email: 'u@example.com',
        isSuperAdmin: false,
        tokenType: 'access',
      },
      { secret: getSecurityConfig().jwtAccessSecret, expiresIn: 300 },
    );

    await expect(
      guard.canActivate(createMockContext({ headers: { authorization: `Bearer ${token}` } })),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('TenantContextGuard blocks cross-tenant x-organization-id spoofing and audits it', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const prisma = {
      organizationMembership: {
        findUnique: vi.fn(),
      },
    } as unknown as PrismaService;
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const auditService = { record: auditRecord } as unknown as AuditService;

    const guard = new TenantContextGuard(reflector, prisma, auditService);
    const req: Partial<AuthenticatedExpressRequest> = {
      url: '/api/v1/organizations/members',
      ip: '127.0.0.1',
      headers: {
        'x-organization-id': '22222222-2222-2222-2222-222222222222',
      },
      jwtClaims: {
        sub: 'user-a',
        sid: 'sess-a',
        orgId: '11111111-1111-1111-1111-111111111111',
        email: 'a@org-a.com',
        isSuperAdmin: false,
        tokenType: 'access',
      },
    };

    await expect(guard.canActivate(createMockContext(req))).rejects.toThrow(ForbiddenException);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'TENANT_ISOLATION_VIOLATION_ATTEMPT',
        organizationId: '11111111-1111-1111-1111-111111111111',
        actorUserId: 'user-a',
      }),
    );
  });

  it('TenantContextGuard attaches verified AuthContext for active tenant member', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const membershipFindUnique = vi.fn().mockResolvedValue({
      status: MembershipStatus.ACTIVE,
      organization: {
        id: '11111111-1111-1111-1111-111111111111',
        status: OrganizationStatus.ACTIVE,
      },
      role: {
        code: RoleCode.DRIVER,
        permissions: [],
      },
    });
    const runInTenantTransaction = vi.fn((_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ organizationMembership: { findUnique: membershipFindUnique } }),
    );
    const prisma = {
      runInTenantTransaction,
    } as unknown as PrismaService;
    const auditService = { record: vi.fn() } as unknown as AuditService;

    const guard = new TenantContextGuard(reflector, prisma, auditService);
    const req: Partial<AuthenticatedExpressRequest> = {
      headers: {},
      jwtClaims: {
        sub: 'driver-1',
        sid: 'sess-1',
        orgId: '11111111-1111-1111-1111-111111111111',
        email: 'driver@org-a.com',
        isSuperAdmin: false,
        tokenType: 'access',
      },
    };

    const allowed = await guard.canActivate(createMockContext(req));
    expect(allowed).toBe(true);
    expect(runInTenantTransaction).toHaveBeenCalledWith(
      '11111111-1111-1111-1111-111111111111',
      expect.any(Function),
    );
    expect(req.auth?.organizationId).toBe('11111111-1111-1111-1111-111111111111');
    expect(req.auth?.role).toBe(Role.DRIVER);
  });

  it('PermissionsGuard blocks privilege escalation for restricted roles', () => {
    const reflector = {
      getAllAndOverride: vi
        .fn()
        .mockReturnValueOnce(false)
        .mockReturnValueOnce([PermissionCode.AUDIT_READ]),
    } as unknown as Reflector;

    const guard = new PermissionsGuard(reflector);
    const req: Partial<AuthenticatedExpressRequest> = {
      auth: {
        userId: 'driver-1',
        sessionId: 'sess-1',
        organizationId: 'org-1',
        email: 'driver@org-a.com',
        role: Role.DRIVER,
        permissions: [PermissionCode.TRIPS_READ, PermissionCode.TRIPS_SELF_UPDATE],
        isPlatformSuperAdmin: false,
      },
    };

    expect(() => guard.canActivate(createMockContext(req))).toThrow(ForbiddenException);
  });
});
