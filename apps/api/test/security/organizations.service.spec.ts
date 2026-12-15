import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { AuthContext, PermissionCode, Role } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { AuthService } from '../../src/auth/auth.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { OrganizationsService } from '../../src/organizations/organizations.service';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('OrganizationsService RLS & Restricted Role Hardening', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const auth: AuthContext = {
    userId: 'u-admin',
    sessionId: 's-admin',
    organizationId: orgId,
    email: 'owner@acme.test',
    role: Role.ORG_OWNER,
    permissions: [PermissionCode.ORG_READ, PermissionCode.USERS_MANAGE],
    isPlatformSuperAdmin: false,
  };

  it('wraps getCurrentOrganization inside runInTenantTransaction', async () => {
    const outerFindUnique = vi.fn();
    const txFindUnique = vi.fn().mockResolvedValue({
      id: orgId,
      name: 'Acme Logistics',
      slug: 'acme',
      timezone: 'UTC',
      currency: 'USD',
      distanceUnit: 'KM',
    });
    const runInTenantTransaction = vi.fn((_org: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ organization: { findUnique: txFindUnique } }),
    );
    const service = new OrganizationsService(
      {
        organization: { findUnique: outerFindUnique },
        runInTenantTransaction,
      } as unknown as PrismaService,
      {} as AuthService,
      { record: vi.fn() } as unknown as AuditService,
      {} as EntitlementService,
      {} as EncryptionService,
    );

    const org = await service.getCurrentOrganization(auth);
    expect(org.id).toBe(orgId);
    expect(runInTenantTransaction).toHaveBeenCalledWith(orgId, expect.any(Function));
    expect(txFindUnique).toHaveBeenCalledWith({ where: { id: orgId } });
    expect(outerFindUnique).not.toHaveBeenCalled();
  });

  it('rejects unprovisioned roles cleanly instead of calling tx.role.create under fleetos_app', async () => {
    const roleCreate = vi.fn();
    const runInTenantTransaction = vi.fn((_org: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        organizationMembership: { findFirst: vi.fn().mockResolvedValue(null) },
        role: {
          findUnique: vi.fn().mockResolvedValue(null),
          create: roleCreate,
        },
        organizationInvitation: { create: vi.fn() },
      }),
    );
    const service = new OrganizationsService(
      { runInTenantTransaction } as unknown as PrismaService,
      {} as AuthService,
      { record: vi.fn() } as unknown as AuditService,
      { assertUserQuota: vi.fn().mockResolvedValue(undefined) } as unknown as EntitlementService,
      {
        generateOpaqueToken: vi.fn().mockReturnValue('opaque-token'),
        hashOpaqueToken: vi.fn().mockReturnValue('hashed-token'),
      } as unknown as EncryptionService,
    );

    await expect(
      service.createInvitation(auth, {
        email: 'member@acme.test',
        role: Role.DISPATCHER,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(roleCreate).not.toHaveBeenCalled();

    await expect(
      service.createInvitation(auth, {
        email: 'super@acme.test',
        role: Role.PLATFORM_SUPER_ADMIN,
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});
