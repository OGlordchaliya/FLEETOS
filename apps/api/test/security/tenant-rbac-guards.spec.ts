import {
  BadRequestException,
  ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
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
  it('JwtAuthGuard rejects missing Bearer token and revoked sessions via verifyAccessSessionById', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const jwtService = new JwtService();
    const verifyAccessSessionById = vi.fn().mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      userId: '22222222-2222-4222-8222-222222222222',
      activeOrganizationId: '33333333-3333-4333-8333-333333333333',
      expiresAt: new Date(Date.now() + 60_000),
      revokedAt: new Date(), // revoked!
      user: {
        id: '22222222-2222-4222-8222-222222222222',
        email: 'u@example.com',
        status: UserStatus.ACTIVE,
        isPlatformSuperAdmin: false,
      },
    });
    const prisma = {
      verifyAccessSessionById,
    } as unknown as PrismaService;

    const guard = new JwtAuthGuard(reflector, jwtService, prisma);

    await expect(guard.canActivate(createMockContext({ headers: {} }))).rejects.toThrow(
      UnauthorizedException,
    );

    const token = await jwtService.signAsync(
      {
        sub: '22222222-2222-4222-8222-222222222222',
        sid: '11111111-1111-4111-8111-111111111111',
        orgId: '33333333-3333-4333-8333-333333333333',
        email: 'u@example.com',
        isSuperAdmin: false,
        tokenType: 'access',
      },
      { secret: getSecurityConfig().jwtAccessSecret, expiresIn: 300 },
    );

    await expect(
      guard.canActivate(createMockContext({ headers: { authorization: `Bearer ${token}` } })),
    ).rejects.toThrow(UnauthorizedException);
    expect(verifyAccessSessionById).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    );
  });

  it('TenantContextGuard rejects malformed x-organization-id UUID headers before hitting DB', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const prisma = {
      runInTenantTransaction: vi.fn(),
    } as unknown as PrismaService;
    const guard = new TenantContextGuard(
      reflector,
      prisma,
      { record: vi.fn() } as unknown as AuditService,
    );

    const req: Partial<AuthenticatedExpressRequest> = {
      headers: { 'x-organization-id': 'not-a-uuid' },
      jwtClaims: {
        sub: 'user-a',
        sid: 'sess-a',
        orgId: '11111111-1111-4111-8111-111111111111',
        email: 'a@org-a.com',
        isSuperAdmin: false,
        tokenType: 'access',
      },
    };

    await expect(guard.canActivate(createMockContext(req))).rejects.toThrow(BadRequestException);
    expect((prisma as unknown as { runInTenantTransaction: ReturnType<typeof vi.fn> }).runInTenantTransaction).not.toHaveBeenCalled();
  });

  it('TenantContextGuard blocks cross-tenant x-organization-id spoofing and audits it', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const prisma = {
      runInTenantTransaction: vi.fn(),
    } as unknown as PrismaService;
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const auditService = { record: auditRecord } as unknown as AuditService;

    const guard = new TenantContextGuard(reflector, prisma, auditService);
    const req: Partial<AuthenticatedExpressRequest> = {
      url: '/api/v1/organizations/members?token=secret-query-param',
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
        metadata: expect.objectContaining({
          path: '/api/v1/organizations/members',
        }),
      }),
    );
  });

  it('TenantContextGuard does NOT grant default permissions to explicit custom non-system roles with empty permissions', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const prisma = {
      runInTenantTransaction: vi.fn((_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          organizationMembership: {
            findUnique: vi.fn().mockResolvedValue({
              status: MembershipStatus.ACTIVE,
              organization: {
                id: '11111111-1111-4111-8111-111111111111',
                status: OrganizationStatus.ACTIVE,
              },
              role: {
                code: RoleCode.ORG_ADMIN,
                isSystem: false,
                permissions: [],
              },
            }),
          },
        }),
      ),
    } as unknown as PrismaService;
    const guard = new TenantContextGuard(reflector, prisma, { record: vi.fn() } as unknown as AuditService);
    const req: Partial<AuthenticatedExpressRequest> = {
      url: '/api/v1/vehicles',
      headers: {},
      jwtClaims: {
        sub: 'user-custom',
        sid: 'sess-custom',
        orgId: '11111111-1111-4111-8111-111111111111',
        email: 'custom@org-a.com',
        isSuperAdmin: false,
        tokenType: 'access',
      },
    };
    const allowed = await guard.canActivate(createMockContext(req));
    expect(allowed).toBe(true);
    expect(req.auth?.permissions).toEqual([]);
  });

  it('TenantContextGuard attaches verified AuthContext for active tenant member and audits super-admin switch', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(false),
    } as unknown as Reflector;
    const membershipFindUnique = vi.fn().mockResolvedValue({
      status: MembershipStatus.ACTIVE,
      organization: {
        id: '22222222-2222-2222-2222-222222222222',
        status: OrganizationStatus.ACTIVE,
      },
      role: {
        code: RoleCode.ORG_ADMIN,
        permissions: [],
      },
    });
    const runInTenantTransaction = vi.fn((_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ organizationMembership: { findUnique: membershipFindUnique } }),
    );
    const prisma = { runInTenantTransaction } as unknown as PrismaService;
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const auditService = { record: auditRecord } as unknown as AuditService;

    const guard = new TenantContextGuard(reflector, prisma, auditService);
    const req: Partial<AuthenticatedExpressRequest> = {
      url: '/api/v1/vehicles',
      headers: { 'x-organization-id': '22222222-2222-2222-2222-222222222222' },
      jwtClaims: {
        sub: 'super-admin-1',
        sid: 'sess-1',
        orgId: '11111111-1111-1111-1111-111111111111',
        email: 'admin@fleetos.local',
        isSuperAdmin: true,
        tokenType: 'access',
      },
    };

    const allowed = await guard.canActivate(createMockContext(req));
    expect(allowed).toBe(true);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'SUPER_ADMIN_TENANT_ACCESS',
        resourceId: '22222222-2222-2222-2222-222222222222',
      }),
    );
    expect(runInTenantTransaction).toHaveBeenCalledWith(
      '22222222-2222-2222-2222-222222222222',
      expect.any(Function),
    );
    expect(req.auth?.organizationId).toBe('22222222-2222-2222-2222-222222222222');
    expect(req.auth?.role).toBe(Role.ORG_ADMIN);
  });

  it('PermissionsGuard blocks privilege escalation for restricted roles', () => {
    const reflector = {
      getAllAndOverride: vi
        .fn()
        .mockReturnValueOnce(false)
        .mockReturnValueOnce([PermissionCode.AUDIT_READ])
        .mockReturnValueOnce(undefined),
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

  it('PermissionsGuard allows DRIVER with TRIPS_SELF_UPDATE via @RequireAnyPermissions while blocking VIEWER', () => {
    const makeReflector = () =>
      ({
        getAllAndOverride: vi
          .fn()
          .mockReturnValueOnce(false)
          .mockReturnValueOnce(undefined)
          .mockReturnValueOnce([PermissionCode.TRIPS_WRITE, PermissionCode.TRIPS_SELF_UPDATE]),
      }) as unknown as Reflector;

    const driverReq: Partial<AuthenticatedExpressRequest> = {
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
    const viewerReq: Partial<AuthenticatedExpressRequest> = {
      auth: {
        userId: 'viewer-1',
        sessionId: 'sess-2',
        organizationId: 'org-1',
        email: 'viewer@org-a.com',
        role: Role.VIEWER,
        permissions: [PermissionCode.TRIPS_READ],
        isPlatformSuperAdmin: false,
      },
    };

    expect(new PermissionsGuard(makeReflector()).canActivate(createMockContext(driverReq))).toBe(true);
    expect(() =>
      new PermissionsGuard(makeReflector()).canActivate(createMockContext(viewerReq)),
    ).toThrow(ForbiddenException);
  });
});
