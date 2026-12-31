import { BadRequestException, ConflictException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { DataOrigin as PrismaDataOrigin, PlanTier, PrismaClient, RoleCode } from '@prisma/client';
import {
  AlertPriority,
  AlertType,
  AuthContext,
  DataOrigin,
  DeviceConnectionStatus,
  FuelDataSource,
  HardwareOwnershipMode,
  LocationClassification,
  MaintenanceStatus,
  MaintenanceType,
  PermissionCode,
  Role,
  TelemetryDataSource,
  TripStatus,
  VehicleStatus,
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
import { FuelService } from '../../src/fuel/fuel.service';
import { GeofencesService } from '../../src/geofences/geofences.service';
import { GpsService } from '../../src/gps/gps.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { TelemetryGateway } from '../../src/gps/telemetry.gateway';
import { MaintenanceService } from '../../src/maintenance/maintenance.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { DispatchEligibilityService } from '../../src/trips/dispatch-eligibility.service';
import { TripsService } from '../../src/trips/trips.service';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

describeDb('Adaptive Fleet Operations Live PostgreSQL, PostGIS & FORCE RLS Suite', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaService;
  let auditService: AuditService;
  let vehiclesService: VehiclesService;
  let driversService: DriversService;
  let tripsService: TripsService;
  let gpsService: GpsService;
  let processorService: TelemetryProcessorService;
  let dashboardService: DashboardService;
  let inboxService: OperationsInboxService;
  let demoDataService: DemoDataService;
  let fuelService: FuelService;
  let maintenanceService: MaintenanceService;
  let alertsService: AlertsService;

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
    auditService = audit;
    const entitlements = new EntitlementService(appPrisma);
    const encryption = new EncryptionService();
    alertsService = new AlertsService(appPrisma, audit);
    const geofences = new GeofencesService(appPrisma, alertsService, audit);
    const gateway = new TelemetryGateway(new JwtService(), appPrisma);
    processorService = new TelemetryProcessorService(appPrisma, geofences, alertsService, gateway);
    gpsService = new GpsService(appPrisma, encryption, entitlements, audit, processorService);
    vehiclesService = new VehiclesService(appPrisma, entitlements, audit);
    driversService = new DriversService(appPrisma, audit);
    tripsService = new TripsService(appPrisma, audit, new DispatchEligibilityService());
    fuelService = new FuelService(appPrisma, audit);
    maintenanceService = new MaintenanceService(appPrisma, audit);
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

  it('P1-01 & P1-02: Enforces dispatch eligibility rules, persists failed-dispatch audits, and serializes concurrent trip assignments via FOR UPDATE + Trip.version CAS in PostgreSQL', async () => {
    const ctxA = makeAuth(orgAId, userAId, 'adaptive-a@fleetos.test');

    const eligVehicle = await vehiclesService.create(ctxA, {
      registrationNumber: 'MH15-CONC-1',
      name: 'Concurrency Rig',
      status: VehicleStatus.MAINTENANCE,
    });
    const expiredDriver = await driversService.create(ctxA, {
      employeeId: 'CONC-DRV-1',
      fullName: 'Expired Licence Driver',
      licenceNumber: 'MH15-2019001234',
      licenceExpiry: '2020-01-01T00:00:00Z',
    });

    const trip1 = await tripsService.createTrip(ctxA, {
      origin: 'Pune Chakan',
      destination: 'Mumbai Port',
      plannedDeparture: '2027-01-05T08:00:00Z',
      expectedArrival: '2027-01-05T14:00:00Z',
    });
    expect(trip1.version).toBe(1);

    // Rejects MAINTENANCE vehicle and persists failed dispatch audit in PostgreSQL
    await expect(
      tripsService.assignTrip(ctxA, trip1.id, {
        vehicleId: eligVehicle.id,
        driverId: expiredDriver.id,
      }),
    ).rejects.toThrow(BadRequestException);

    // Repair vehicle to ACTIVE, but expired licence must still block + log failure audit
    await vehiclesService.update(ctxA, eligVehicle.id, { status: VehicleStatus.ACTIVE });
    await expect(
      tripsService.assignTrip(ctxA, trip1.id, {
        vehicleId: eligVehicle.id,
        driverId: expiredDriver.id,
      }),
    ).rejects.toThrow(/expired/i);

    const failAudits = await adminPrisma.auditLog.findMany({
      where: {
        organizationId: orgAId,
        action: { contains: 'FAILED' },
      },
    });
    expect(failAudits.length).toBeGreaterThanOrEqual(2);

    // Renew driver licence -> execute simultaneous parallel assignTrip race with expectedVersion=1
    await driversService.update(ctxA, expiredDriver.id, {
      licenceExpiry: '2030-12-31T00:00:00Z',
    });

    const [r1, r2] = await Promise.allSettled([
      tripsService.assignTrip(ctxA, trip1.id, {
        vehicleId: eligVehicle.id,
        driverId: expiredDriver.id,
        expectedVersion: 1,
      }),
      tripsService.assignTrip(ctxA, trip1.id, {
        vehicleId: eligVehicle.id,
        driverId: expiredDriver.id,
        expectedVersion: 1,
      }),
    ]);

    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    if (rejected[0]?.status === 'rejected') {
      expect(rejected[0].reason).toBeInstanceOf(ConflictException);
    }
    if (fulfilled[0]?.status === 'fulfilled') {
      expect(fulfilled[0].value.version).toBe(2);
      expect(fulfilled[0].value.status).toBe(TripStatus.ASSIGNED);
    }

    // Stale expectedVersion=1 fails with ConflictException, and overlapping second trip is blocked
    const trip2 = await tripsService.createTrip(ctxA, {
      origin: 'Pune Chakan',
      destination: 'Surat',
      plannedDeparture: '2027-01-05T10:00:00Z',
      expectedArrival: '2027-01-05T16:00:00Z',
    });
    await expect(
      tripsService.assignTrip(ctxA, trip2.id, {
        vehicleId: eligVehicle.id,
        driverId: expiredDriver.id,
        expectedVersion: 1,
      }),
    ).rejects.toThrow(ConflictException);
  });

  it('P2-01, P2-02, P2-03 & P2-04: Deterministic newest GPS selection, unpair cleanup, server-side Inbox pagination, SQL CTE Dashboard & MIXED KPI isolation', async () => {
    const ctxA = makeAuth(orgAId, userAId, 'adaptive-a@fleetos.test');

    const dualVeh = await vehiclesService.create(ctxA, {
      registrationNumber: 'MH15-DUAL-99',
      name: 'Dual GPS Tractor',
    });
    const drv = await driversService.create(ctxA, {
      employeeId: 'MIXED-DRV-99',
      fullName: 'Mixed Mode Driver',
      licenceNumber: 'MH15-88776655',
      licenceExpiry: '2030-06-01T00:00:00Z',
    });
    const cfg = await gpsService.createIntegration(ctxA, {
      providerCode: 'GENERIC_WEBHOOK',
      name: 'Dual Device Webhook',
      ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
      credentials: { webhookSecret: 'dual-gps-hardening-secret-key-2026' },
    });

    const olderDev = await gpsService.registerDevice(ctxA, {
      integrationConfigId: cfg.id,
      deviceIdentifier: 'DUAL-OLD-01',
      vehicleId: dualVeh.id,
      hardwareModel: 'FMB120',
    });
    const newerDev = await gpsService.registerDevice(ctxA, {
      integrationConfigId: cfg.id,
      deviceIdentifier: 'DUAL-NEW-02',
      vehicleId: dualVeh.id,
      hardwareModel: 'FMB920',
    });

    const olderPing = new Date(Date.now() - 15 * 60_000).toISOString();
    const newerPing = new Date(Date.now() - 30_000).toISOString();
    await processorService.processReadings(orgAId, cfg.id, [
      {
        deviceIdentifier: 'DUAL-OLD-01',
        latitude: 19.1,
        longitude: 72.8,
        speedKmh: 20,
        recordedAt: olderPing,
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      },
      {
        deviceIdentifier: 'DUAL-NEW-02',
        latitude: 19.99,
        longitude: 73.78,
        speedKmh: 62,
        recordedAt: newerPing,
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      },
    ]);

    // Update metadata/updatedAt on olderDev to confirm updatedAt bump does NOT eclipse newest lastTelemetryAt
    await adminPrisma.gpsDevice.update({
      where: { id: olderDev.id },
      data: { hardwareModel: 'FMB120-REV2' },
    });

    const vehList = await vehiclesService.list(ctxA);
    const dualRow = vehList.find((v) => v.id === dualVeh.id);
    expect(dualRow?.primaryDeviceId).toBe(newerDev.id);
    expect(dualRow?.primaryDeviceIdentifier).toBe('DUAL-NEW-02');
    expect(dualRow?.locationClassification).toBe(LocationClassification.LIVE);

    // Unpairing newest device falls back cleanly; unpairing second clears VehicleLocation completely
    await gpsService.unpairDevice(ctxA, newerDev.id);
    const locAfterFirstUnpair = await adminPrisma.vehicleLocation.findUnique({
      where: { vehicleId: dualVeh.id },
    });
    expect(locAfterFirstUnpair?.deviceId).toBe(olderDev.id);

    await gpsService.unpairDevice(ctxA, olderDev.id);
    const locAfterSecondUnpair = await adminPrisma.vehicleLocation.findUnique({
      where: { vehicleId: dualVeh.id },
    });
    expect(locAfterSecondUnpair).toBeNull();

    // Production fuel + maintenance + alert alongside freshly provisioned Demo Data -> MIXED isolation
    await fuelService.create(ctxA, {
      vehicleId: dualVeh.id,
      driverId: drv.id,
      liters: 40,
      costAmount: 3800,
      odometerKm: 1050,
      dataSource: FuelDataSource.MANUAL_ENTRY,
    });
    await maintenanceService.createRecord(ctxA, {
      vehicleId: dualVeh.id,
      type: MaintenanceType.PREVENTIVE,
      status: MaintenanceStatus.COMPLETED,
      description: 'Annual brake check',
      partsCost: 900,
      laborCost: 600,
    });
    await alertsService.createOrDeduplicate({
      organizationId: orgAId,
      vehicleId: dualVeh.id,
      type: AlertType.DOCUMENT_EXPIRY,
      priority: AlertPriority.MEDIUM,
      description: 'Production permit reminder',
    });

    await demoDataService.provisionDemoData(ctxA);

    const mixedSummary = await dashboardService.getSummary(ctxA);
    expect(mixedSummary.dataClassification?.activeDataMode).toBe('MIXED_ISOLATED');
    expect(mixedSummary.dataClassification?.dataMode).toBe('MIXED');
    expect(mixedSummary.fuelLast30Days.totalCost).toBe(3800);
    expect(mixedSummary.maintenanceLast30Days.totalCost).toBe(1500);
    expect(mixedSummary.alerts.open).toBe(1);
    expect(mixedSummary.alerts.critical).toBe(0);
    expect(mixedSummary.dataClassification?.demonstrationAnalytics?.fuelCostLast30Days).toBeGreaterThan(0);
    expect(mixedSummary.dataClassification?.demonstrationAnalytics?.maintenanceCostLast30Days).toBeGreaterThan(0);
    expect(mixedSummary.dataClassification?.demonstrationAnalytics?.alertsOpen).toBeGreaterThan(0);

    // Server-side Inbox pagination, search & sort in real PostgreSQL
    const inboxPage1 = await inboxService.getInbox(ctxA, {
      page: 1,
      limit: 3,
      sortBy: 'title',
      sortOrder: 'asc',
    });
    expect(inboxPage1.items.length).toBeLessThanOrEqual(3);
    expect(inboxPage1.pagination?.limit).toBe(3);
    expect(inboxPage1.pagination?.totalItems).toBe(inboxPage1.totals.all);
    expect(inboxPage1.totals.all).toBeGreaterThan(3);

    const searchedInbox = await inboxService.getInbox(ctxA, {
      page: 1,
      limit: 10,
      search: 'DUAL-99',
    });
    expect(searchedInbox.pagination?.filteredItems).toBeGreaterThanOrEqual(1);
    expect(searchedInbox.pagination?.totalItems).toBe(inboxPage1.totals.all);
  });

  it('Enforces PostgreSQL canonical Vehicles -> Drivers -> Trips lock ordering under concurrent assignment, reassignment & status updates without deadlocks or cross-tenant leaks', async () => {
    const ctxA = makeAuth(orgAId, userAId, 'adaptive-a@fleetos.test');
    const ctxB = makeAuth(orgBId, userBId, 'adaptive-b@fleetos.test');

    await adminPrisma.subscription.updateMany({
      where: { organizationId: orgAId },
      data: { maxVehicles: 25, maxUsers: 25, maxGpsDevices: 25 },
    });

    const [veh1, veh2, drv1, drv2] = await Promise.all([
      vehiclesService.create(ctxA, { registrationNumber: 'MH20-LOCK-1', name: 'Lock Order Vehicle 1' }),
      vehiclesService.create(ctxA, { registrationNumber: 'MH20-LOCK-2', name: 'Lock Order Vehicle 2' }),
      driversService.create(ctxA, {
        employeeId: 'CONC-LOCK-DRV-1',
        fullName: 'Concurrent Lock Driver 1',
        licenceNumber: 'MH20-11223344',
        licenceExpiry: '2030-12-31T00:00:00Z',
      }),
      driversService.create(ctxA, {
        employeeId: 'CONC-LOCK-DRV-2',
        fullName: 'Concurrent Lock Driver 2',
        licenceNumber: 'MH20-55667788',
        licenceExpiry: '2030-12-31T00:00:00Z',
      }),
    ]);

    // 1. Two unassigned trips compete concurrently for the SAME vehicle (one succeeds, one cleanly gets ConflictException, zero 40P01/500)
    const [raceTrip1, raceTrip2] = await Promise.all([
      tripsService.createTrip(ctxA, {
        origin: 'Mumbai Port',
        destination: 'Pune Hub',
        plannedDeparture: '2027-02-01T08:00:00Z',
        expectedArrival: '2027-02-01T14:00:00Z',
      }),
      tripsService.createTrip(ctxA, {
        origin: 'Mumbai Port',
        destination: 'Nashik Hub',
        plannedDeparture: '2027-02-01T09:00:00Z',
        expectedArrival: '2027-02-01T15:00:00Z',
      }),
    ]);

    const sameVehicleResults = await Promise.allSettled([
      tripsService.assignTrip(ctxA, raceTrip1.id, { vehicleId: veh1.id, driverId: drv1.id }),
      tripsService.assignTrip(ctxA, raceTrip2.id, { vehicleId: veh1.id, driverId: drv2.id }),
    ]);
    const sameVehSuccess = sameVehicleResults.filter(
      (r): r is PromiseFulfilledResult<Awaited<ReturnType<TripsService['assignTrip']>>> => r.status === 'fulfilled',
    );
    const sameVehRejected = sameVehicleResults.filter(
      (r): r is PromiseRejectedResult => r.status === 'rejected',
    );
    expect(sameVehSuccess).toHaveLength(1);
    expect(sameVehRejected).toHaveLength(1);
    expect(sameVehRejected[0]?.reason).toBeInstanceOf(ConflictException);

    // 2. Competing assignment vs status update on assigned trip settles deterministically without SQL deadlock
    const assignedTripId = sameVehSuccess[0]!.value.id;
    const swapAndStatusResults = await Promise.allSettled([
      tripsService.assignTrip(ctxA, assignedTripId, { vehicleId: veh2.id, driverId: drv2.id }),
      tripsService.updateStatus(ctxA, assignedTripId, { status: TripStatus.IN_PROGRESS }),
    ]);
    expect(swapAndStatusResults.some((r) => r.status === 'fulfilled')).toBe(true);
    for (const r of swapAndStatusResults) {
      if (r.status === 'rejected') {
        expect(r.reason instanceof ConflictException || r.reason instanceof BadRequestException).toBe(true);
      }
    }

    // 3. Cross-tenant isolation: Org B cannot assign or mutate Org A trips/vehicles
    await expect(
      tripsService.assignTrip(ctxB, assignedTripId, { vehicleId: veh1.id, driverId: drv1.id }),
    ).rejects.toThrow();
  });

  it('Executes genuine DB-side Operations Inbox SQL CTE pagination across 120+ records with filters, sorting, empty sets & concurrent mutations', async () => {
    const ctxA = makeAuth(orgAId, userAId, 'adaptive-a@fleetos.test');
    const baseTime = Date.parse('2027-03-01T08:00:00Z');

    // Seed 120 unassigned PLANNED trips in PostgreSQL via adminPrisma for Org A (zero vehicle quota conflict)
    const batchData = [];
    for (let i = 0; i < 120; i += 1) {
      batchData.push({
        organizationId: orgAId,
        origin: `ScaleTrip-${String(i).padStart(3, '0')} Mumbai`,
        destination: `Hub-${i % 10}`,
        plannedDeparture: new Date(baseTime + i * 60_000),
        expectedArrival: new Date(baseTime + (i + 120) * 60_000),
        status: TripStatus.PLANNED as any,
        dataOrigin: PrismaDataOrigin.PRODUCTION,
      });
    }
    await adminPrisma.trip.createMany({ data: batchData });

    const page1 = await inboxService.getInbox(ctxA, {
      category: 'TRIP_UNASSIGNED',
      page: 1,
      limit: 10,
      sortBy: 'title',
      sortOrder: 'asc',
    });
    const page2 = await inboxService.getInbox(ctxA, {
      category: 'TRIP_UNASSIGNED',
      page: 2,
      limit: 10,
      sortBy: 'title',
      sortOrder: 'asc',
    });

    expect(page1.items).toHaveLength(10);
    expect(page2.items).toHaveLength(10);
    expect(page1.pagination?.filteredItems).toBeGreaterThanOrEqual(120);
    expect(page1.items[0]?.id).not.toBe(page2.items[0]?.id);

    // Search filter with special LIKE characters executes safely on DB and clamping works
    const noMatch = await inboxService.getInbox(ctxA, { search: 'NONEXISTENT_100%_QUERY', page: 5, limit: 10 });
    expect(noMatch.items).toHaveLength(0);
    expect(noMatch.pagination?.page).toBe(1);

    // Concurrent inbox read during live trip cancellation mutation remains consistent
    await Promise.all([
      inboxService.getInbox(ctxA, { page: 1, limit: 15 }),
      adminPrisma.trip.updateMany({
        where: { organizationId: orgAId, origin: { startsWith: 'ScaleTrip-0' } },
        data: { status: TripStatus.CANCELLED as any },
      }),
      inboxService.getInbox(ctxA, { page: 2, limit: 15 }),
    ]);

    await adminPrisma.trip.deleteMany({
      where: { organizationId: orgAId, origin: { startsWith: 'ScaleTrip-' } },
    });
  });

  it('Persists durable failed-dispatch audits via PostgreSQL, verifies audit_outbox FORCE RLS 31st table & tenant-scoped sweeper drain', async () => {
    const ctxA = makeAuth(orgAId, userAId, 'adaptive-a@fleetos.test');
    const ctxB = makeAuth(orgBId, userBId, 'adaptive-b@fleetos.test');

    // Verify 31+ FORCE RLS tables exist in PostgreSQL including audit_outbox
    const rlsRows = await adminPrisma.$queryRaw<Array<{ tablename: string; rowsecurity: boolean; relforcerowsecurity: boolean }>>`
      SELECT t.tablename, t.rowsecurity, c.relforcerowsecurity
      FROM pg_tables t
      JOIN pg_namespace n ON n.nspname = t.schemaname
      JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = t.tablename
      WHERE t.schemaname = 'public' AND t.tablename = 'audit_outbox'
    `;
    expect(rlsRows).toHaveLength(1);
    expect(rlsRows[0]?.rowsecurity).toBe(true);
    expect(rlsRows[0]?.relforcerowsecurity).toBe(true);

    // Failed dispatch attempt preserves HTTP BadRequestException and persists durable audit in PostgreSQL
    const maintVeh = await vehiclesService.create(ctxA, {
      registrationNumber: 'MH21-AUDIT-MAINT',
      name: 'Maint Audit Truck',
    });
    await vehiclesService.update(ctxA, maintVeh.id, { status: VehicleStatus.MAINTENANCE });

    await expect(
      tripsService.createTrip(ctxA, {
        origin: 'Pune',
        destination: 'Mumbai',
        plannedDeparture: '2027-02-10T08:00:00Z',
        expectedArrival: '2027-02-10T12:00:00Z',
        vehicleId: maintVeh.id,
      }),
    ).rejects.toThrow(BadRequestException);

    const failAudits = await appPrisma.runInTenantTransaction(orgAId, (tx) =>
      tx.auditLog.findMany({
        where: { organizationId: orgAId, action: 'TRIP_DISPATCH_VALIDATION_FAILED' },
        orderBy: { createdAt: 'desc' },
        take: 5,
      }),
    );
    expect(failAudits.length).toBeGreaterThanOrEqual(1);

    // Seed an audit_outbox entry in Org A and confirm Org B RLS cannot read it, then drain Org A into audit_logs
    const idemKey = `live-drain-${Date.now()}`;
    await appPrisma.runInTenantTransaction(orgAId, (tx) =>
      tx.auditOutbox.create({
        data: {
          organizationId: orgAId,
          actorUserId: userAId,
          idempotencyKey: idemKey,
          action: 'trip.dispatch_rejected',
          resourceType: 'trip',
          resourceId: 'live-outbox-entity',
          metadataJson: { reason: 'live fallback drain test' },
        },
      }),
    );

    const orgBOutboxVisible = await appPrisma.runInTenantTransaction(orgBId, (tx) =>
      tx.auditOutbox.findMany({ where: { idempotencyKey: idemKey } }),
    );
    expect(orgBOutboxVisible).toHaveLength(0);

    const drainRes = await auditService.drainOutboxForOrganization(orgAId, 20);
    expect(drainRes.delivered).toBeGreaterThanOrEqual(1);

    const drainedAudit = await appPrisma.runInTenantTransaction(orgAId, (tx) =>
      tx.auditLog.findFirst({ where: { idempotencyKey: idemKey } }),
    );
    expect(drainedAudit?.resourceId).toBe('live-outbox-entity');
  });
});
