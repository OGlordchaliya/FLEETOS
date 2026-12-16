import { BadRequestException, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthContext, Role } from '@fleetos/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminController } from '../../src/admin/admin.controller';
import type { AuditService } from '../../src/audit/audit.service';
import { MailerService } from '../../src/notifications/mailer.service';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { SuperAdminGuard } from '../../src/security/guards/super-admin.guard';

describe('Phase K Transactional Mailer & Super Admin Guard (K-01 / K-03)', () => {
  afterEach(() => {
    delete process.env.SMTP_HOST;
  });

  it('K-01: reports not_configured honestly when SMTP_HOST unset and rejects CRLF header injection', async () => {
    const mailer = new MailerService();
    const res = await mailer.sendTransactionalEmail({
      to: 'ops@acme.test',
      subject: 'Welcome',
      textBody: 'Hello',
    });
    expect(res.sent).toBe(false);
    expect(res.status).toBe('not_configured');

    await expect(
      mailer.sendTransactionalEmail({
        to: 'ops@acme.test\r\nBcc: evil@attacker.test',
        subject: 'Injected',
        textBody: 'Hello',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('K-03: blocks non-super-admin roles and audits authorized Super Admin directory reads', async () => {
    const reflector = {
      getAllAndOverride: vi.fn().mockReturnValue(true),
    } as unknown as Reflector;
    const guard = new SuperAdminGuard(reflector);

    const makeCtx = (isPlatformSuperAdmin: boolean) =>
      ({
        getHandler: () => () => undefined,
        getClass: () => AdminController,
        switchToHttp: () => ({
          getRequest: () => ({
            auth: {
              userId: 'u-1',
              sessionId: 's-1',
              organizationId: '11111111-1111-4111-8111-111111111111',
              email: 'admin@acme.test',
              role: isPlatformSuperAdmin ? Role.PLATFORM_SUPER_ADMIN : Role.ORG_OWNER,
              permissions: [],
              isPlatformSuperAdmin,
            } satisfies AuthContext,
          }),
        }),
      }) as unknown as ExecutionContext;

    expect(() => guard.canActivate(makeCtx(false))).toThrow(ForbiddenException);
    expect(guard.canActivate(makeCtx(true))).toBe(true);

    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const controller = new AdminController(
      {
        getAuthClient: () => ({
          organization: {
            findMany: vi.fn().mockResolvedValue([
              {
                id: '11111111-1111-4111-8111-111111111111',
                name: 'Acme Fleet',
                slug: 'acme-fleet',
                status: 'ACTIVE',
                timezone: 'UTC',
                createdAt: new Date('2026-12-01T00:00:00.000Z'),
              },
            ]),
          },
        }),
      } as unknown as PrismaService,
      { record: auditRecord } as unknown as AuditService,
    );

    const rows = await controller.listOrganizations({
      userId: 'u-super',
      sessionId: 's-super',
      organizationId: '11111111-1111-4111-8111-111111111111',
      email: 'super@fleetos.test',
      role: Role.PLATFORM_SUPER_ADMIN,
      permissions: [],
      isPlatformSuperAdmin: true,
    });
    expect(rows).toHaveLength(1);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: null,
        action: 'SUPER_ADMIN_TENANT_LIST',
      }),
    );
  });
});
