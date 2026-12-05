import { PrismaClient, RoleCode } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PrismaService } from '../../src/prisma/prisma.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

function buildSingleConnAppUrl(): string {
  const base = process.env.APP_DATABASE_URL?.trim();
  if (!base) {
    throw new Error(
      'APP_DATABASE_URL must be explicitly set when RUN_DB_INTEGRATION_TESTS=true (provision via infra/scripts/provision-db-roles).',
    );
  }
  return base.includes('connection_limit=')
    ? base
    : `${base}${base.includes('?') ? '&' : '?'}connection_limit=1`;
}

const ALL_TENANT_TABLES = [
  'subscriptions',
  'vehicles',
  'drivers',
  'vehicle_assignments',
  'routes',
  'trips',
  'trip_events',
  'fuel_records',
  'maintenance_schedules',
  'maintenance_records',
  'documents',
  'alerts',
  'notifications',
  'gps_devices',
  'vehicle_locations',
  'telemetry_events',
  'geofences',
  'geofence_vehicles',
  'geofence_events',
  'webhook_receipts',
  'organization_memberships',
  'user_sessions',
  'organization_invitations',
  'integration_configs',
  'audit_logs',
] as const;

describeDb('PostgreSQL Fail-Closed RLS & SECURITY DEFINER Integration (fleetos_app NOBYPASSRLS)', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaService;

  const orgAId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
  const orgBId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
  const userId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
  const driverAId = 'dddddddd-dddd-4ddd-8ddd-111111111111';
  const driverBId = 'dddddddd-dddd-4ddd-8ddd-222222222222';
  const vehicleAId = 'eeeeeeee-eeee-4eee-8eee-111111111111';
  const vehicleBId = 'eeeeeeee-eeee-4eee-8eee-222222222222';
  const sessionAId = 'ffffffff-ffff-4fff-8fff-111111111111';

  beforeAll(async () => {
    adminPrisma = new PrismaClient();
    await adminPrisma.$connect();

    await adminPrisma.trip.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
    await adminPrisma.vehicle.deleteMany({ where: { id: { in: [vehicleAId, vehicleBId] } } });
    await adminPrisma.driver.deleteMany({ where: { id: { in: [driverAId, driverBId] } } });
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

    await adminPrisma.userSession.create({
      data: {
        id: sessionAId,
        userId,
        activeOrganizationId: orgAId,
        refreshTokenHash: 'test-refresh-hash-001',
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });

    await adminPrisma.driver.createMany({
      data: [
        {
          id: driverAId,
          organizationId: orgAId,
          employeeId: 'DRV-A-1',
          fullName: 'Driver A',
          licenceNumber: 'LIC-A-1',
        },
        {
          id: driverBId,
          organizationId: orgBId,
          employeeId: 'DRV-B-1',
          fullName: 'Driver B',
          licenceNumber: 'LIC-B-1',
        },
      ],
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
      datasources: { db: { url: buildSingleConnAppUrl() } },
    });
    await appPrisma.$connect();
  });

  afterAll(async () => {
    if (appPrisma) {
      await appPrisma.$disconnect();
    }
    if (adminPrisma) {
      await adminPrisma.trip.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await adminPrisma.vehicle.deleteMany({ where: { id: { in: [vehicleAId, vehicleBId] } } });
      await adminPrisma.driver.deleteMany({ where: { id: { in: [driverAId, driverBId] } } });
      await adminPrisma.userSession.deleteMany({ where: { userId } });
      await adminPrisma.organizationMembership.deleteMany({ where: { userId } });
      await adminPrisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
      await adminPrisma.user.deleteMany({ where: { id: userId } });
      await adminPrisma.$disconnect();
    }
  });

  it('verifies fleetos_app & fleetos_auth_definer are NOSUPERUSER NOBYPASSRLS and all 25 tenant tables FORCE RLS', async () => {
    const roles = await adminPrisma.$queryRaw<
      Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
    >`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname IN ('fleetos_app', 'fleetos_auth_definer') ORDER BY rolname`;

    expect(roles).toHaveLength(2);
    for (const r of roles) {
      expect(r.rolsuper).toBe(false);
      expect(r.rolbypassrls).toBe(false);
    }

    const rlsTables = await adminPrisma.$queryRaw<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >`SELECT relname, relrowsecurity, relforcerowsecurity
      FROM pg_class
      WHERE relnamespace = 'public'::regnamespace
        AND relkind = 'r'`;

    const byName = new Map(rlsTables.map((t) => [t.relname, t]));
    for (const expectedTable of ALL_TENANT_TABLES) {
      const entry = byName.get(expectedTable);
      expect(entry, `Missing table ${expectedTable}`).toBeDefined();
      expect(entry?.relrowsecurity, `RLS not enabled on ${expectedTable}`).toBe(true);
      expect(entry?.relforcerowsecurity, `FORCE RLS missing on ${expectedTable}`).toBe(true);
    }
  });

  it('fails closed on missing or invalid/malformed tenant context across reads and writes', async () => {
    expect(await appPrisma.vehicle.findMany()).toHaveLength(0);
    expect(await appPrisma.driver.findMany()).toHaveLength(0);
    expect(await appPrisma.organizationMembership.findMany()).toHaveLength(0);
    expect(await appPrisma.userSession.findMany()).toHaveLength(0);
    expect(await appPrisma.auditLog.findMany()).toHaveLength(0);

    // Invalid / malformed custom setting string MUST evaluate to NULL and fail closed (0 rows, blocked insert)
    await appPrisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_organization_id', 'not-a-valid-uuid', true)`;
      expect(await tx.vehicle.findMany()).toHaveLength(0);
      expect(await tx.driver.findMany()).toHaveLength(0);

      await expect(
        tx.vehicle.create({
          data: {
            organizationId: orgAId,
            registrationNumber: 'MALFORMED-CTX',
            name: 'Blocked',
            vehicleType: 'TRUCK',
            manufacturer: 'MAN',
            model: 'TGX',
            year: 2025,
          },
        }),
      ).rejects.toThrow(/row-level security policy/i);
    });
  });

  it('denies custom GUC spoofing and prevents SET ROLE impersonation of fleetos_auth_definer', async () => {
    await appPrisma.$transaction(async (tx) => {
      // Attempting old user-settable GUC trick must yield 0 rows on ALL tables
      await tx.$executeRaw`SELECT set_config('app.system_auth_context', 'fleetos_auth_lookup', true)`;
      expect(await tx.organizationMembership.findMany()).toHaveLength(0);
      expect(await tx.userSession.findMany()).toHaveLength(0);
      expect(await tx.integrationConfig.findMany()).toHaveLength(0);
      expect(await tx.vehicle.findMany()).toHaveLength(0);
    });

    await expect(
      appPrisma.$executeRaw`SET ROLE fleetos_auth_definer`,
    ).rejects.toThrow(/permission denied/i);
  });

  it('enforces read/insert/update/delete tenant isolation between Org A and Org B', async () => {
    const aVehicles = await appPrisma.runInTenantTransaction(orgAId, (tx) => tx.vehicle.findMany());
    expect(aVehicles.map((v) => v.id)).toEqual([vehicleAId]);

    const aDrivers = await appPrisma.runInTenantTransaction(orgAId, (tx) => tx.driver.findMany());
    expect(aDrivers.map((d) => d.id)).toEqual([driverAId]);

    // Cross-tenant INSERT blocked by WITH CHECK
    await expect(
      appPrisma.runInTenantTransaction(orgAId, (tx) =>
        tx.driver.create({
          data: {
            organizationId: orgBId,
            employeeId: 'CROSS-B',
            fullName: 'Cross Driver',
            licenceNumber: 'X-1',
          },
        }),
      ),
    ).rejects.toThrow(/row-level security policy/i);

    // Cross-tenant UPDATE/DELETE touches 0 rows under Org A
    const updResult = await appPrisma.runInTenantTransaction(orgAId, (tx) =>
      tx.vehicle.updateMany({ where: { id: vehicleBId }, data: { name: 'Tampered' } }),
    );
    expect(updResult.count).toBe(0);

    const delResult = await appPrisma.runInTenantTransaction(orgAId, (tx) =>
      tx.vehicle.deleteMany({ where: { id: vehicleBId } }),
    );
    expect(delResult.count).toBe(0);
  });

  it('resets tenant GUC after commit so single-connection pools never leak across requests', async () => {
    const inside = await appPrisma.runInTenantTransaction(orgAId, (tx) => tx.vehicle.findMany());
    expect(inside).toHaveLength(1);

    const setting = await appPrisma.$queryRaw<Array<{ current_org: string | null }>>`
      SELECT NULLIF(current_setting('app.current_organization_id', true), '') AS current_org
    `;
    expect(setting[0]?.current_org ?? null).toBeNull();
    expect(await appPrisma.vehicle.findMany()).toHaveLength(0);
  });

  it('SECURITY DEFINER auth boundary blocks unauthorized org switches and allows verified lookup without fleet table exposure', async () => {
    const verified = await appPrisma.verifyAccessSessionById(sessionAId, userId);
    expect(verified?.activeOrganizationId).toBe(orgAId);

    // Switching into Org B without membership MUST return false
    expect(await appPrisma.switchUserSessionOrganization(sessionAId, userId, orgBId)).toBe(false);

    // Direct fleet table access without tenant context remains empty after SECURITY DEFINER calls
    expect(await appPrisma.vehicle.findMany()).toHaveLength(0);
  });
});
