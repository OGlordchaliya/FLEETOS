import { BadRequestException, ConflictException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataOrigin as PrismaDataOrigin, PlanTier, PrismaClient, RoleCode } from '@prisma/client';
import {
  AuthContext,
  DataOrigin,
  DeviceConnectionStatus,
  HardwareOwnershipMode,
  LocationClassification,
  PermissionCode,
  Role,
  TelemetryDataSource,
  TripStatus,
} from '@fleetos/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { DashboardService } from '../../src/dashboard/dashboard.service';
import { OperationsInboxService } from '../../src/dashboard/operations-inbox.service';
import { DemoDataService } from '../../src/demo-data/demo-data.service';
import { DriversService } from '../../src/drivers/drivers.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { AlertsService } from '../../src/alerts/alerts.service';
import { GeofencesService } from '../../src/geofences/geofences.service';
import { GpsService } from '../../src/gps/gps.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { TelemetryGateway } from '../../src/gps/telemetry.gateway';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TripsService } from '../../src/trips/trips.service';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

describeDb('Adaptive Fleet Operations Live PostgreSQL, PostGIS & FORCE RLS Suite', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaService;
  let vehiclesService: VehiclesService;
  let driversService: DriversService;
  let tripsService: TripsService;
  let gpsService: GpsService;
  let processorService: TelemetryProcessorService;
  let dashboardService: DashboardService;
  let inboxService: OperationsInboxService;
  let demoDataService: DemoDataService;

  const orgAId = 'd1111111-1111-4111-8111-111111111111';
  const orgBId = 'd2222222-2222-4222-8222-222222222222';
  const userAId = 'da111111-1111-4111-8111-111111111111';
  const userBId = 'db222222-2222-4222-8222-222222222222';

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
    if (!adminUrl || !appUrl) {
      throw new Error('FLEETOS_ADMIN_DATABASE_URL and APP_DATABASE_URL are required.');
    }

    adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });
    appPrisma = new PrismaService({ datasources: { db: { url: appUrl } } });
    await adminPrisma.$connect();
    await appPrisma.$connect();

    const audit = new AuditService(appPrisma);
    const entitlements = new EntitlementService(appPrisma);
    const encryption = new EncryptionService();
    const alerts = new AlertsService(appPrisma, audit);
    const geofences = new GeofencesService(appPrisma, alerts, audit);
    const gateway = new TelemetryGateway(new JwtService(), appPrisma);
    processorService = new TelemetryProcessorService(appPrisma, geofences, alerts, gateway);
    gpsService = new GpsService(appPrisma, encryption, entitlements, audit, processorService);
    vehiclesService = new VehiclesService(appPrisma, entitlements, audit);
    driversService = new DriversService(appPrisma, audit);
    tripsService = new TripsService(appPrisma, audit);
    dashboardService = new DashboardService(appPrisma);
    inboxService = new OperationsInboxService(appPrisma);
    demoDataService = new DemoDataService(appPrisma, encryption, audit);

    await adminPrisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    await adminPrisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });

    const ownerRole = await adminPrisma.role.findUniqueOrThrow({ where: { code: RoleCode.ORG_OWNER } });
    await adminPrisma.organization.createMany({
      data: [
        { id: orgAId, name: 'Adaptive Org A', slug: 'adaptive-org-a', status: 'ACTIVE' },
        { id: orgBId, name: 'Adaptive Org B', slug: 'adaptive-org-b', status: 'ACTIVE' },
      ],
    });
    await adminPrisma.subscription.createMany({
      data: [
        { organizationId: orgAId, planTier: PlanTier.FREE_TRIAL, status: 'ACTIVE', maxVehicles: 5, maxUsers: 10, maxGpsDevices: 5 },
        { organizationId: orgBId, planTier: PlanTier.FREE_TRIAL, status: 'ACTIVE', maxVehicles: 5, maxUsers: 10, maxGpsDevices: 5 },
      ],
    });
    await adminPrisma.user.createMany({
      data: [
        { id: userAId, email: 'adaptive-a@fleetos.test', passwordHash: 'argon2', fullName: 'Owner A', status: 'ACTIVE' },
        { id: userBId, email: 'adaptive-b@fleetos.test', passwordHash: 'argon2', fullName: 'Owner B', status: 'ACTIVE' },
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

  it('Executes full progressive Vehicle/Driver/GPS/Trip lifecycle, unassigned GPS reconciliation, Adaptive Dashboard, Inbox, Demo isolation & cross-tenant separation', async () => {
    const ctxA = makeAuth(orgAId, userAId, 'adaptive-a@fleetos.test');
    const ctxB = makeAuth(orgBId, userBId, 'adaptive-b@fleetos.test');

    // Empty dashboard baseline
    const initialDash = await dashboardService.getSummary(ctxA);
    expect(initialDash.vehicles.total).toBe(0);
    expect(initialDash.drivers.total).toBe(0);
    expect(initialDash.dataClassification?.activeDataMode).toBe('EMPTY');

    // 1. Plan trip with zero vehicle & zero driver
    const plannedTrip = await tripsService.createTrip(ctxA, {
      origin: 'Nashik ICD',
      destination: 'JNPT Port',
      plannedDeparture: '2026-12-31T08:00:00Z',
      expectedArrival: '2026-12-31T14:00:00Z',
    });
    expect(plannedTrip.status).toBe(TripStatus.PLANNED);
    await expect(
      tripsService.updateStatus(ctxA, plannedTrip.id, { status: TripStatus.IN_PROGRESS }),
    ).rejects.toThrow(BadRequestException);

    // 2. Progressive vehicle (no manufacturer/model/year/driver/GPS) & driver (no licenceNumber)
    const minVeh = await vehiclesService.create(ctxA, {
      registrationNumber: 'MH15-ADAPT-1',
      name: 'Progressive Truck 1',
    });
    expect(minVeh.locationClassification).toBe(LocationClassification.NOT_CONFIGURED);

    const minDrv = await driversService.create(ctxA, {
      employeeId: 'ADAPT-DRV-1',
      fullName: 'Asha Driver',
    });
    expect(minDrv.licenceNumber).toBeNull();

    // 3. Independent GPS onboarding & unassigned telemetry BEFORE mapping
    const cfg = await gpsService.createIntegration(ctxA, {
      providerCode: 'GENERIC_WEBHOOK',
      name: 'Org A Webhook',
      ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
      credentials: { webhookSecret: 'adaptive-webhook-secret-key-2026' },
    });
    const unmappedDev = await gpsService.registerDevice(ctxA, {
      integrationConfigId: cfg.id,
      deviceIdentifier: 'TRK-PG-UNMAPPED-1',
      hardwareModel: 'FMB920',
    });
    expect(unmappedDev.vehicleId).toBeNull();

    const pingTs = new Date(Date.now() - 10 * 60_000).toISOString(); // 10 min ago -> STALE
    const ingestRes = await processorService.processReadings(orgAId, cfg.id, [
      {
        deviceIdentifier: 'TRK-PG-UNMAPPED-1',
        latitude: 19.9975,
        longitude: 73.7898,
        speedKmh: 45,
        recordedAt: pingTs,
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      },
    ]);
    expect(ingestRes.accepted).toBe(1);

    const devHistory = await gpsService.getDeviceHistory(ctxA, unmappedDev.id);
    expect(devHistory).toHaveLength(1);
    expect(devHistory[0]!.vehicleId).toBeNull();

    // 4. Reconcile unmapped GPS onto progressive vehicle & verify STALE classification (NOT LIVE)
    const pairedDev = await gpsService.pairDevice(ctxA, unmappedDev.id, {
      vehicleId: minVeh.id,
      reconcileUnassignedTelemetry: true,
    });
    expect(pairedDev.vehicleId).toBe(minVeh.id);

    const liveRows = await gpsService.getLiveTracking(ctxA);
    expect(liveRows[0]!.locationClassification).toBe(LocationClassification.STALE);
    expect(liveRows[0]!.connectionStatus).toBe(DeviceConnectionStatus.STALE);

    // 5. Provision isolated Demo Data alongside production records & verify separation
    const demoProvision = await demoDataService.provisionDemoData(ctxA);
    expect(demoProvision.created.vehicles).toBe(5);
    expect(demoProvision.status.hasDemoData).toBe(true);
    expect(demoProvision.status.hasProductionData).toBe(true);

    // Cannot create 6th production vehicle if quota was 5 (currently only 1 production vehicle exists, so quota allows!)
    const prodVeh2 = await vehiclesService.create(ctxA, {
      registrationNumber: 'MH15-ADAPT-2',
      name: 'Second Production Truck',
    });
    expect(prodVeh2.dataOrigin).toBe(DataOrigin.PRODUCTION);

    // Assign & complete progressive trip
    const assignedTrip = await tripsService.assignTrip(ctxA, plannedTrip.id, {
      vehicleId: minVeh.id,
      driverId: minDrv.id,
    });
    expect(assignedTrip.status).toBe(TripStatus.ASSIGNED);
    expect(await tripsService.getTripEvents(ctxA, plannedTrip.id)).toHaveLength(2);

    // Org B sees zero Org A inbox/demo/trips under FORCE RLS
    const inboxB = await inboxService.getInbox(ctxB);
    expect(inboxB.totals.all).toBe(0);
    expect((await dashboardService.getSummary(ctxB)).vehicles.total).toBe(0);

    // Clean up ONLY demo data -> production vehicles, drivers, trips, telemetry survive untouched
    const cleanup = await demoDataService.cleanupDemoData(ctxA);
    expect(cleanup.removed.vehicles).toBe(5);
    expect(cleanup.status.hasDemoData).toBe(false);
    const remainingDash = await dashboardService.getSummary(ctxA);
    expect(remainingDash.vehicles.total).toBe(2);
    expect(remainingDash.dataClassification?.activeDataMode).toBe('PRODUCTION_ONLY');
    expect(remainingDash.dataClassification?.demonstrationVehicles).toBe(0);

    // Duplicate demo cleanup is safe zero-op and verifies remaining production records
    const secondCleanup = await demoDataService.cleanupDemoData(ctxA);
    expect(secondCleanup.removed.vehicles).toBe(0);
    expect(secondCleanup.productionRecordsUntouched).toBeGreaterThanOrEqual(4);
    expect(
      await adminPrisma.vehicle.count({
        where: { organizationId: orgAId, dataOrigin: PrismaDataOrigin.PRODUCTION },
      }),
    ).toBe(2);
  });
});
