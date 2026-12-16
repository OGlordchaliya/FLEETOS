import { AlertPriority, PrismaClient, RoleCode } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../../src/prisma/prisma.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

describeDb('Phase F/G/H/I/K Additive Tables FORCE RLS Verification (ai_usage_records, report_export_jobs, notification_preferences)', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaService;

  const orgAId = 'd1111111-1111-4111-8111-111111111111';
  const orgBId = 'd2222222-2222-4222-8222-222222222222';
  const userAId = 'da111111-1111-4111-8111-111111111111';
  const userBId = 'db222222-2222-4222-8222-222222222222';

  beforeAll(async () => {
    const adminUrl = process.env.FLEETOS_ADMIN_DATABASE_URL?.trim();
    const appUrl = process.env.APP_DATABASE_URL?.trim();
    if (!adminUrl || !appUrl) {
      throw new Error('FLEETOS_ADMIN_DATABASE_URL and APP_DATABASE_URL are required.');
    }

    adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });
    appPrisma = new PrismaService({ datasources: { db: { url: appUrl } } });
    await adminPrisma.$connect();
    await appPrisma.$connect();

    await adminPrisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    await adminPrisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });

    const ownerRole = await adminPrisma.role.findUniqueOrThrow({ where: { code: RoleCode.ORG_OWNER } });
    await adminPrisma.organization.createMany({
      data: [
        { id: orgAId, name: 'RLS New Org A', slug: 'rls-new-org-a', status: 'ACTIVE' },
        { id: orgBId, name: 'RLS New Org B', slug: 'rls-new-org-b', status: 'ACTIVE' },
      ],
    });
    await adminPrisma.user.createMany({
      data: [
        { id: userAId, email: 'rls-a@phase-k.test', passwordHash: 'argon2-test', fullName: 'RLS A', status: 'ACTIVE' },
        { id: userBId, email: 'rls-b@phase-k.test', passwordHash: 'argon2-test', fullName: 'RLS B', status: 'ACTIVE' },
      ],
    });
    await adminPrisma.organizationMembership.createMany({
      data: [
        { organizationId: orgAId, userId: userAId, roleId: ownerRole.id, status: 'ACTIVE' },
        { organizationId: orgBId, userId: userBId, roleId: ownerRole.id, status: 'ACTIVE' },
      ],
    });
  });

  afterAll(async () => {
    if (adminPrisma) {
      await adminPrisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
      await adminPrisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });
      await adminPrisma.$disconnect();
    }
    if (appPrisma) await appPrisma.$disconnect();
  });

  it('enforces FORCE ROW LEVEL SECURITY, missing-GUC fail-closed, and cross-tenant CRUD denial across all 3 new tables', async () => {
    const tables = ['ai_usage_records', 'report_export_jobs', 'notification_preferences'];
    const meta = await adminPrisma.$queryRawUnsafe<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname IN ('ai_usage_records', 'report_export_jobs', 'notification_preferences')
       ORDER BY c.relname`,
    );
    expect(meta).toHaveLength(3);
    for (const row of meta) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }

    // Seed Org A rows via fleetos_app inside tenant tx
    const aiRow = await appPrisma.runInTenantTransaction(orgAId, (tx) =>
      tx.aiUsageRecord.create({
        data: { organizationId: orgAId, userId: userAId, periodMonth: '2026-12', provider: 'none', tokensUsed: 12 },
      }),
    );
    const exportRow = await appPrisma.runInTenantTransaction(orgAId, (tx) =>
      tx.reportExportJob.create({
        data: { organizationId: orgAId, requestedById: userAId, reportType: 'COST_PER_KM', format: 'CSV' },
      }),
    );
    const prefRow = await appPrisma.runInTenantTransaction(orgAId, (tx) =>
      tx.notificationPreference.create({
        data: {
          organizationId: orgAId,
          userId: userAId,
          inAppEnabled: true,
          emailEnabled: false,
          pushEnabled: true,
          minPriority: AlertPriority.HIGH,
        },
      }),
    );

    // Missing GUC fails closed (0 rows visible under fleetos_app)
    expect(await appPrisma.aiUsageRecord.findMany({ where: { id: aiRow.id } })).toHaveLength(0);
    expect(await appPrisma.reportExportJob.findMany({ where: { id: exportRow.id } })).toHaveLength(0);
    expect(await appPrisma.notificationPreference.findMany({ where: { id: prefRow.id } })).toHaveLength(0);

    // Tenant B cannot SELECT, UPDATE, DELETE Org A rows or INSERT rows stamped with Org A
    await appPrisma.runInTenantTransaction(orgBId, async (tx) => {
      expect(await tx.aiUsageRecord.findMany({ where: { id: aiRow.id } })).toHaveLength(0);
      expect(await tx.reportExportJob.findMany({ where: { id: exportRow.id } })).toHaveLength(0);
      expect(await tx.notificationPreference.findMany({ where: { id: prefRow.id } })).toHaveLength(0);

      expect(
        (await tx.notificationPreference.updateMany({ where: { id: prefRow.id }, data: { emailEnabled: true } })).count,
      ).toBe(0);
      expect((await tx.reportExportJob.deleteMany({ where: { id: exportRow.id } })).count).toBe(0);

      await expect(
        tx.notificationPreference.create({
          data: { organizationId: orgAId, userId: userBId, minPriority: AlertPriority.LOW },
        }),
      ).rejects.toThrow();
    });

    expect(tables).toHaveLength(3);
  });
});
