import { PrismaClient, RoleCode } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../../src/prisma/prisma.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

const SINGLE_CONN_APP_URL = (() => {
  const base =
    process.env.APP_DATABASE_URL ??
    'postgresql://fleetos_app:fleetos_app_dev_only_change_me@localhost:5432/fleetos_test?schema=public';
  return base.includes('connection_limit=')
    ? base
    : `${base}${base.includes('?') ? '&' : '?'}connection_limit=1`;
})();

describeDb('PostgreSQL Fail-Closed RLS Integration (fleetos_app NOBYPASSRLS)', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaService;

  const orgAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const orgBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  const userId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
  const vehicleAId = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
  const vehicleBId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee2';

  beforeAll(async () => {
    adminPrisma = new PrismaClient();
    await adminPrisma.$connect();

    // Clean any leftovers from interrupted runs
    await adminPrisma.vehicle.deleteMany({ where: { id: { in: [vehicleAId, vehicleBId] } } });
    await adminPrisma.userSession.deleteMany({ where: { userId } });
    await adminPrisma.organizationMembership.deleteMany({ where: { userId } });
    await adminPrisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    await adminPrisma.user.deleteMany({ where: { id: userId } });

    const role = await adminPrisma.role.findUniqueOrThrow({ where: { code: RoleCode.ORG_OWNER } });

    await adminPrisma.organization.createMany({
      data: [
        { id: orgAId, name: 'RLS Tenant A', slug: 'rls-tenant-a' },
        { id: orgBId, name: 'RLS Tenant B', slug: 'rls-tenant-b' },
      ],
    });

    await adminPrisma.user.create({
      data: {
        id: userId,
        email: 'rls-test@fleetos.local',
        passwordHash: 'not-used-in-rls-test',
        fullName: 'RLS Test User',
      },
    });

    await adminPrisma.organizationMembership.create({
      data: {
        organizationId: orgAId,
        userId,
        roleId: role.id,
      },
    });

    await adminPrisma.vehicle.createMany({
      data: [
        {
          id: vehicleAId,
          organizationId: orgAId,
          registrationNumber: 'RLS-A-001',
          name: 'Tenant A Truck',
          vehicleType: 'TRUCK',
          manufacturer: 'Volvo',
          model: 'FH16',
          year: 2025,
        },
        {
          id: vehicleBId,
          organizationId: orgBId,
          registrationNumber: 'RLS-B-001',
          name: 'Tenant B Truck',
          vehicleType: 'TRUCK',
          manufacturer: 'Scania',
          model: 'R500',
          year: 2025,
        },
      ],
    });

    appPrisma = new PrismaService({
      datasources: { db: { url: SINGLE_CONN_APP_URL } },
    });
    await appPrisma.$connect();
  });

  afterAll(async () => {
    if (appPrisma) {
      await appPrisma.$disconnect();
    }
    if (adminPrisma) {
      await adminPrisma.vehicle.deleteMany({ where: { id: { in: [vehicleAId, vehicleBId] } } });
      await adminPrisma.userSession.deleteMany({ where: { userId } });
      await adminPrisma.organizationMembership.deleteMany({ where: { userId } });
      await adminPrisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
      await adminPrisma.user.deleteMany({ where: { id: userId } });
      await adminPrisma.$disconnect();
    }
  });

  it('verifies fleetos_app is non-superuser NOBYPASSRLS and FORCE ROW LEVEL SECURITY is enabled', async () => {
    const roles = await adminPrisma.$queryRaw<
      Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'fleetos_app'`;

    expect(roles).toHaveLength(1);
    expect(roles[0]?.rolsuper).toBe(false);
    expect(roles[0]?.rolbypassrls).toBe(false);

    const tables = await adminPrisma.$queryRaw<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relname IN ('vehicles', 'drivers', 'trips', 'vehicle_locations', 'organization_memberships', 'user_sessions', 'audit_logs')`;

    expect(tables).toHaveLength(7);
    for (const tbl of tables) {
      expect(tbl.relrowsecurity).toBe(true);
      expect(tbl.relforcerowsecurity).toBe(true);
    }
  });

  it('fails closed when no tenant context is set: returns 0 rows on reads and blocks writes', async () => {
    const leakedVehicles = await appPrisma.vehicle.findMany();
    expect(leakedVehicles).toHaveLength(0);

    const leakedMemberships = await appPrisma.organizationMembership.findMany();
    expect(leakedMemberships).toHaveLength(0);

    await expect(
      appPrisma.vehicle.create({
        data: {
          organizationId: orgAId,
          registrationNumber: 'UNSCOPED-WRITE',
          name: 'Blocked Truck',
          vehicleType: 'TRUCK',
          manufacturer: 'MAN',
          model: 'TGX',
          year: 2025,
        },
      }),
    ).rejects.toThrow(/row-level security policy/i);
  });

  it('isolates Tenant A from Tenant B inside runInTenantTransaction even without WHERE clauses', async () => {
    const tenantAVehicles = await appPrisma.runInTenantTransaction(orgAId, (tx) =>
      tx.vehicle.findMany({ orderBy: { registrationNumber: 'asc' } }),
    );
    expect(tenantAVehicles).toHaveLength(1);
    expect(tenantAVehicles[0]?.id).toBe(vehicleAId);

    const tenantBVehicles = await appPrisma.runInTenantTransaction(orgBId, (tx) =>
      tx.vehicle.findMany({ orderBy: { registrationNumber: 'asc' } }),
    );
    expect(tenantBVehicles).toHaveLength(1);
    expect(tenantBVehicles[0]?.id).toBe(vehicleBId);

    // Cross-tenant INSERT inside Tenant A transaction targeting Tenant B must fail WITH CHECK
    await expect(
      appPrisma.runInTenantTransaction(orgAId, (tx) =>
        tx.vehicle.create({
          data: {
            organizationId: orgBId,
            registrationNumber: 'SPOOF-B-001',
            name: 'Spoofed Truck',
            vehicleType: 'TRUCK',
            manufacturer: 'DAF',
            model: 'XF',
            year: 2025,
          },
        }),
      ),
    ).rejects.toThrow(/row-level security policy/i);
  });

  it('resets tenant GUC after transaction commit so pooled connections never leak tenant context', async () => {
    const inside = await appPrisma.runInTenantTransaction(orgAId, (tx) => tx.vehicle.findMany());
    expect(inside).toHaveLength(1);

    // Immediately reuse the single pooled connection without a tenant transaction
    const setting = await appPrisma.$queryRaw<Array<{ current_org: string | null }>>`
      SELECT NULLIF(current_setting('app.current_organization_id', true), '') AS current_org
    `;
    expect(setting[0]?.current_org ?? null).toBeNull();

    const afterPoolReuse = await appPrisma.vehicle.findMany();
    expect(afterPoolReuse).toHaveLength(0);
  });

  it('runInSystemAuthTransaction permits pre-tenant auth lookup without exposing core fleet tables', async () => {
    const memberships = await appPrisma.runInSystemAuthTransaction('AUTH_LOGIN', (tx) =>
      tx.organizationMembership.findMany({ where: { userId } }),
    );
    expect(memberships).toHaveLength(1);
    expect(memberships[0]?.organizationId).toBe(orgAId);

    const coreVehiclesDuringAuth = await appPrisma.runInSystemAuthTransaction('AUTH_LOGIN', (tx) =>
      tx.vehicle.findMany(),
    );
    expect(coreVehiclesDuringAuth).toHaveLength(0);
  });
});
