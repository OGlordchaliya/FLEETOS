import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('PrismaService & AuditService Fail-Closed RLS Context', () => {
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

  it('PrismaService.runInSystemAuthTransaction sets transaction-local app.system_auth_context', async () => {
    const prisma = new PrismaService();
    const executeRaw = vi.fn().mockResolvedValue(1);
    const txClient = { $executeRaw: executeRaw };

    (prisma as unknown as { $transaction: unknown }).$transaction = vi.fn(
      async (cb: (tx: typeof txClient) => Promise<unknown>) => cb(txClient),
    );

    const result = await prisma.runInSystemAuthTransaction('AUTH_LOGIN', async () => 'session-ok');

    expect(result).toBe('session-ok');
    expect(executeRaw).toHaveBeenCalledTimes(1);
    const sqlArg = executeRaw.mock.calls[0]?.[0];
    expect(JSON.stringify(sqlArg)).toContain('app.system_auth_context');
    expect(JSON.stringify(sqlArg)).toContain('fleetos_auth_lookup');
  });

  it('AuditService.record routes tenant logs through runInTenantTransaction and null-org logs through runInSystemAuthTransaction', async () => {
    const tenantCreate = vi.fn().mockResolvedValue({ id: 'a-1' });
    const sysCreate = vi.fn().mockResolvedValue({ id: 'a-2' });

    const runInTenantTransaction = vi.fn(
      async (_orgId: string, cb: (tx: { auditLog: { create: typeof tenantCreate } }) => Promise<void>) =>
        cb({ auditLog: { create: tenantCreate } }),
    );
    const runInSystemAuthTransaction = vi.fn(
      async (_purpose: string, cb: (tx: { auditLog: { create: typeof sysCreate } }) => Promise<void>) =>
        cb({ auditLog: { create: sysCreate } }),
    );

    const audit = new AuditService({
      runInTenantTransaction,
      runInSystemAuthTransaction,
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
      actorUserId: 'user-1',
      action: 'AUTH_EMAIL_VERIFIED',
      resourceType: 'User',
    });

    expect(runInSystemAuthTransaction).toHaveBeenCalledWith('AUDIT_SYSTEM', expect.any(Function));
    expect(sysCreate).toHaveBeenCalledTimes(1);
  });
});
