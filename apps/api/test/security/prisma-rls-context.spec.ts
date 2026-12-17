import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { getSecurityConfig } from '../../src/common/config/security.config';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('PrismaService SECURITY DEFINER Boundary, AuditService & Secret Config Fail-Closed Checks', () => {
  it('PrismaService.runInTenantTransaction rejects invalid organizationId before executing SQL', async () => {
    const prisma = new PrismaService();
    const txSpy = vi.fn();
    (prisma as unknown as { $transaction: typeof txSpy }).$transaction = txSpy;

    await expect(
      prisma.runInTenantTransaction("'; DROP TABLE vehicles; --", async () => 'nope'),
    ).rejects.toThrow(/Invalid organizationId/i);

    await expect(prisma.runInTenantTransaction('', async () => 'nope')).rejects.toThrow(
      /Invalid organizationId/i,
    );

    expect(txSpy).not.toHaveBeenCalled();
  });

  it('PrismaService.runInTenantTransaction sets transaction-local app.current_organization_id via set_config', async () => {
    const prisma = new PrismaService();
    const executeRaw = vi.fn().mockResolvedValue(1);
    const txClient = { $executeRaw: executeRaw };

    (prisma as unknown as { $transaction: unknown }).$transaction = vi.fn(
      async (cb: (tx: typeof txClient) => Promise<unknown>) => cb(txClient),
    );

    const orgId = '11111111-1111-4111-8111-111111111111';
    const result = await prisma.runInTenantTransaction(orgId, async (tx) => {
      expect(tx).toBe(txClient);
      return 'ok';
    });

    expect(result).toBe('ok');
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const callArgs = executeRaw.mock.calls[0];
    expect(JSON.stringify(callArgs)).toContain('set_config');
    expect(JSON.stringify(callArgs)).toContain('app.current_organization_id');
    expect(callArgs?.[1]).toBe(orgId);
  });

  it('PrismaService SECURITY DEFINER helpers validate UUID inputs before querying', async () => {
    const prisma = new PrismaService();
    const queryRaw = vi.fn();
    (prisma as unknown as { $queryRaw: typeof queryRaw }).$queryRaw = queryRaw;

    expect(await prisma.verifyAccessSessionById('bad-uuid', '11111111-1111-4111-8111-111111111111')).toBeNull();
    expect(await prisma.listUserActiveMemberships('bad-uuid')).toEqual([]);
    expect(await prisma.resolveActiveWebhookIntegration('bad-uuid')).toBeNull();
    expect(
      await prisma.switchUserSessionOrganization(
        'bad-uuid',
        '11111111-1111-4111-8111-111111111111',
        '22222222-2222-4222-8222-222222222222',
      ),
    ).toBe(false);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  it('AuditService.record routes tenant logs through runInTenantTransaction and null-org logs through insertSystemAuditLog', async () => {
    const tenantCreate = vi.fn().mockResolvedValue({ id: 'a-1' });
    const insertSystemAuditLog = vi.fn().mockResolvedValue(undefined);

    const runInTenantTransaction = vi.fn(
      async (_orgId: string, cb: (tx: { auditLog: { create: typeof tenantCreate } }) => Promise<void>) =>
        cb({ auditLog: { create: tenantCreate } }),
    );

    const audit = new AuditService({
      runInTenantTransaction,
      insertSystemAuditLog,
    } as unknown as PrismaService);

    await audit.record({
      organizationId: '11111111-1111-4111-8111-111111111111',
      actorUserId: 'user-1',
      action: 'VEHICLE_CREATED',
      resourceType: 'Vehicle',
    });

    expect(runInTenantTransaction).toHaveBeenCalledWith(
      '11111111-1111-4111-8111-111111111111',
      expect.any(Function),
    );
    expect(tenantCreate).toHaveBeenCalledTimes(1);

    await audit.record({
      organizationId: null,
      actorUserId: '22222222-2222-4222-8222-222222222222',
      action: 'AUTH_EMAIL_VERIFIED',
      resourceType: 'User',
    });

    expect(insertSystemAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        actorUserId: '22222222-2222-4222-8222-222222222222',
        action: 'AUTH_EMAIL_VERIFIED',
      }),
    );
  });

  it('getSecurityConfig fails closed in staging and production when required secrets or DB credentials are missing or duplicated', () => {
    const snapshot = { ...process.env };
    try {
      process.env.NODE_ENV = 'staging';
      process.env.DATABASE_URL = 'postgresql://fleetos_app:CHANGE_ME_LOCAL_ONLY@db/fleetos';
      expect(() => getSecurityConfig()).toThrow(/DATABASE_URL/i);

      process.env.DATABASE_URL = 'postgresql://fleetos_app:RealStrongSecret999!@db/fleetos';
      expect(() => getSecurityConfig()).toThrow(/AUTH_DATABASE_URL/i);

      process.env.AUTH_DATABASE_URL = 'postgresql://fleetos_app:RealStrongSecret999!@db/fleetos';
      expect(() => getSecurityConfig()).toThrow(/distinct database credentials/i);

      process.env.AUTH_DATABASE_URL = 'postgresql://fleetos_auth:DifferentStrongSecret999!@db/fleetos';
      process.env.JWT_ACCESS_SECRET = 'same-secret-over-32-characters-long-123456';
      process.env.JWT_REFRESH_SECRET = 'same-secret-over-32-characters-long-123456';
      process.env.INTEGRATION_ENCRYPTION_KEY =
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      expect(() => getSecurityConfig()).toThrow(/distinct secrets/i);

      process.env.JWT_REFRESH_SECRET = 'different-secret-over-32-characters-long-7890';
      delete process.env.CORS_ORIGIN;
      expect(() => getSecurityConfig()).toThrow(/CORS_ORIGIN/i);
      process.env.CORS_ORIGIN = '*';
      expect(() => getSecurityConfig()).toThrow(/CORS_ORIGIN/i);
      process.env.CORS_ORIGIN = 'https://app.fleetos.example';
      expect(getSecurityConfig().requiresStrictSecrets).toBe(true);
    } finally {
      process.env = snapshot;
    }
  });
});
