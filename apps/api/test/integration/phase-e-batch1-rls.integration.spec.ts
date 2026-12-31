import { ConflictException } from '@nestjs/common';
import { PlanTier, PrismaClient, RoleCode } from '@prisma/client';
import {
  ImportEntityType,
  ImportJobStatus,
  ImportSourceFormat,
  PermissionCode,
  Role,
  type AuthContext,
} from '@fleetos/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { DriversService } from '../../src/drivers/drivers.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { ImportsService } from '../../src/imports/imports.service';
import { OrganizationsService } from '../../src/organizations/organizations.service';
import { AuthService } from '../../src/auth/auth.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

describeDb('Phase E Batch 1 Live PostgreSQL FORCE RLS, Integrity Constraints & Customer Imports Suite', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaService;
  let authPrisma: PrismaService;
  let vehiclesService: VehiclesService;
  let driversService: DriversService;
  let orgService: OrganizationsService;
  let importsService: ImportsService;

  const orgAId = 'f1111111-1111-4111-8111-111111111111';
  const orgBId = 'f2222222-2222-4222-8222-222222222222';
  const userAId = 'fa111111-1111-4111-8111-111111111111';
  const userBId = 'fb222222-2222-4222-8222-222222222222';

  const makeAuth = (orgId: string, userId: string, email: string): AuthContext => ({
    userId,
    sessionId: userId,
    organizationId: orgId,
    email,
    role: Role.ORG_OWNER,
    permissions: Object.values(PermissionCode),
    isPlatformSuperAdmin: false,
  });

  beforeAll(async () => {
    const adminUrl = process.env.FLEETOS_ADMIN_DATABASE_URL?.trim();
    const appUrl = process.env.APP_DATABASE_URL?.trim();
    const authUrl = process.env.AUTH_DATABASE_URL?.trim();
    if (!adminUrl || !appUrl || !authUrl) {
      throw new Error('FLEETOS_ADMIN_DATABASE_URL, APP_DATABASE_URL, and AUTH_DATABASE_URL are required.');
    }

    adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });
    appPrisma = new PrismaService({ datasources: { db: { url: appUrl } } }, authUrl);
    authPrisma = new PrismaService({ datasources: { db: { url: authUrl } } }, authUrl);
    await adminPrisma.$connect();
    await appPrisma.$connect();
    await authPrisma.$connect();

    const audit = new AuditService(appPrisma);
    const entitlements = new EntitlementService(appPrisma);
    vehiclesService = new VehiclesService(appPrisma, entitlements, audit);
    driversService = new DriversService(appPrisma, audit);
    orgService = new OrganizationsService(
      appPrisma,
      {} as unknown as AuthService,
      audit,
      entitlements,
      new EncryptionService(),
    );
    importsService = new ImportsService(appPrisma, entitlements, audit);

    await adminPrisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    await adminPrisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });

    const ownerRole = await adminPrisma.role.findUniqueOrThrow({ where: { code: RoleCode.ORG_OWNER } });
    await adminPrisma.organization.createMany({
      data: [
        { id: orgAId, name: 'Batch 1 Org A', slug: 'batch1-org-a', status: 'ACTIVE' },
        { id: orgBId, name: 'Batch 1 Org B', slug: 'batch1-org-b', status: 'ACTIVE' },
      ],
    });
    await adminPrisma.subscription.createMany({
      data: [
        { organizationId: orgAId, planTier: PlanTier.FREE_TRIAL, status: 'ACTIVE', maxVehicles: 10, maxUsers: 10, maxGpsDevices: 10 },
        { organizationId: orgBId, planTier: PlanTier.FREE_TRIAL, status: 'ACTIVE', maxVehicles: 10, maxUsers: 10, maxGpsDevices: 10 },
      ],
    });
    await adminPrisma.user.createMany({
      data: [
        { id: userAId, email: 'batch1-a@fleetos.test', passwordHash: 'argon2', fullName: 'Batch A', status: 'ACTIVE' },
        { id: userBId, email: 'batch1-b@fleetos.test', passwordHash: 'argon2', fullName: 'Batch B', status: 'ACTIVE' },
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
    if (authPrisma) await authPrisma.$disconnect();
  });

  it('Enforces data_import_jobs FORCE RLS, fleetos_auth least-privilege, partial unique driver assignment index & end-to-end onboarding/import rollback', async () => {
    // 1. Verify data_import_jobs RLS + fleetos_auth zero privilege
    const rlsMeta = await adminPrisma.$queryRawUnsafe<
      Array<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>
    >(
      `SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = 'data_import_jobs'`,
    );
    expect(rlsMeta[0]?.relrowsecurity).toBe(true);
    expect(rlsMeta[0]?.relforcerowsecurity).toBe(true);

    const authHasPrivilege = await adminPrisma.$queryRawUnsafe<Array<{ priv: boolean }>>(
      `SELECT has_table_privilege('fleetos_auth', 'public.data_import_jobs', 'SELECT') AS priv`,
    );
    expect(authHasPrivilege[0]?.priv).toBe(false);

    // 2. Onboarding works on empty org A
    const ctxA = makeAuth(orgAId, userAId, 'batch1-a@fleetos.test');
    const ctxB = makeAuth(orgBId, userBId, 'batch1-b@fleetos.test');
    const initialOnboarding = await orgService.getOnboardingStatus(ctxA);
    expect(initialOnboarding.completedRequiredSteps).toBe(0);

    // 3. Preview, execute & isolate CSV vehicle import in Org A
    const csv = [
      'registrationNumber,name,vehicleType,manufacturer,model,year',
      'B1-TRK-01,Convoy Alpha,Heavy Truck,Tata,Prima,2025',
      'B1-TRK-02,Convoy Beta,Van,Ford,Transit,2025',
    ].join('\n');

    const preview = await importsService.previewImport(ctxA, {
      entityType: ImportEntityType.VEHICLES,
      sourceFormat: ImportSourceFormat.CSV,
      fileName: 'batch1-vehicles.csv',
      contentBase64: Buffer.from(csv).toString('base64'),
    });
    expect(preview.summary.validRows).toBe(2);

    // Tenant B cannot see or execute Org A's import job
    expect(await importsService.listJobs(ctxB)).toHaveLength(0);
    await expect(importsService.executeImport(ctxB, preview.id, {})).rejects.toThrow();

    const executed = await importsService.executeImport(ctxA, preview.id, { skipDuplicates: true });
    expect(executed.status).toBe(ImportJobStatus.COMPLETED);
    expect(executed.importedRecordCount).toBe(2);

    // 4. Test DB partial unique index for active driver assignment concurrency
    const vehicles = await vehiclesService.list(ctxA);
    const driver = await driversService.create(ctxA, {
      employeeId: 'B1-DRV-01',
      fullName: 'Rohan Batch1',
      licenceNumber: 'DL-B1-1234',
      userId: userAId,
    });
    const assignOutcomes = await Promise.allSettled([
      vehiclesService.assignDriver(ctxA, vehicles[0]!.id, { driverId: driver.id }),
      vehiclesService.assignDriver(ctxA, vehicles[1]!.id, { driverId: driver.id }),
    ]);
    const fulfilled = assignOutcomes.filter((r) => r.status === 'fulfilled');
    const rejected = assignOutcomes.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictException);

    // Referenced vehicles cannot be destructively rolled back
    await expect(importsService.rollbackImport(ctxA, executed.id)).rejects.toThrow(ConflictException);
  });
});
