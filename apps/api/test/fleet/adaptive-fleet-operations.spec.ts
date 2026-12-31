import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import {
  DataOrigin as PrismaDataOrigin,
  DeviceConnectionStatus as PrismaDeviceConnectionStatus,
  FuelType as PrismaFuelType,
  TripStatus as PrismaTripStatus,
  VehicleStatus as PrismaVehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  classifyLocationStatus,
  CompletenessStatus,
  DataOrigin,
  DeviceConnectionStatus,
  evaluateDriverCompleteness,
  evaluateGpsDeviceCompleteness,
  evaluateTripCompleteness,
  evaluateVehicleCompleteness,
  LocationClassification,
  PermissionCode,
  Role,
  TelemetryDataSource,
  TripStatus,
} from '@fleetos/shared-types';
import { validate } from 'class-validator';
import { plainToInstance } from 'class-transformer';
import { describe, expect, it, vi } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { DashboardService } from '../../src/dashboard/dashboard.service';
import { OperationsInboxService } from '../../src/dashboard/operations-inbox.service';
import { DemoDataService } from '../../src/demo-data/demo-data.service';
import { DriversService } from '../../src/drivers/drivers.service';
import { CreateDriverDto } from '../../src/drivers/dto/driver.dto';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { GeofencesService } from '../../src/geofences/geofences.service';
import { GpsService } from '../../src/gps/gps.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { TelemetryGateway } from '../../src/gps/telemetry.gateway';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MaintenanceSweeperWorker } from '../../src/queues/maintenance-sweeper.worker';
import { RedisService } from '../../src/queues/redis.service';
import { CreateTripDto } from '../../src/trips/dto/trip.dto';
import { TripsService } from '../../src/trips/trips.service';
import { CreateVehicleDto } from '../../src/vehicles/dto/vehicle.dto';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

describe('Adaptive Fleet Operations — Unit, Domain & Security Verification', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';
  const auth: AuthContext = {
    userId,
    sessionId: 'sess-adaptive-1',
    organizationId: orgId,
    email: 'owner@adaptive.test',
    role: Role.ORG_OWNER,
    permissions: Object.values(PermissionCode),
    isPlatformSuperAdmin: false,
  };

  it('Tests 1-5 & 22: Allows progressive DTO creation without driver/GPS/licence/vehicle while enforcing operational dispatch prerequisites', async () => {
    const minVehicleDto = plainToInstance(CreateVehicleDto, {
      registrationNumber: 'MH12-AD-001',
      name: 'Progressive Hauler',
    });
    expect(await validate(minVehicleDto)).toHaveLength(0);

    const minDriverDto = plainToInstance(CreateDriverDto, {
      employeeId: 'DRV-P01',
      fullName: 'Asha Progressive',
    });
    expect(await validate(minDriverDto)).toHaveLength(0);

    const minTripDto = plainToInstance(CreateTripDto, {
      origin: 'Mumbai Hub',
      destination: 'Pune Yard',
      plannedDeparture: '2026-12-31T08:00:00Z',
      expectedArrival: '2026-12-31T12:00:00Z',
    });
    expect(await validate(minTripDto)).toHaveLength(0);

    const now = new Date();
    const vehiclesCreate = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'veh-p1',
      ...data,
      fuelType: PrismaFuelType.DIESEL,
      odometerKm: 0,
      status: PrismaVehicleStatus.ACTIVE,
      insuranceExpiry: null,
      registrationExpiry: null,
      fitnessExpiry: null,
      permitExpiry: null,
      pollutionExpiry: null,
      createdAt: now,
      updatedAt: now,
      assignments: [],
      gpsDevices: [],
      location: null,
    }));

    const vTx = {
      vehicle: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: vehiclesCreate,
      },
    };
    const vService = new VehiclesService(
      { runInTenantTransaction: vi.fn((_o, fn) => fn(vTx)) } as unknown as PrismaService,
      { assertVehicleQuota: vi.fn().mockResolvedValue(undefined) } as unknown as EntitlementService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
    );
    const createdVeh = await vService.create(auth, minVehicleDto);
    expect(createdVeh.assignedDriverId).toBeNull();
    expect(createdVeh.gpsDeviceCount).toBe(0);
    expect(createdVeh.locationClassification).toBe(LocationClassification.NOT_CONFIGURED);
    expect(createdVeh.completeness?.status).toBe(CompletenessStatus.INCOMPLETE);
    expect(createdVeh.completeness?.issues.map((i) => i.code)).toContain('VEHICLE_NO_DRIVER');
    expect(createdVeh.completeness?.issues.map((i) => i.code)).toContain('VEHICLE_NO_GPS');

    // Trip planned without vehicle or driver stays PLANNED and blocks IN_PROGRESS until resources assigned
    let storedTrip = {
      id: 'trip-p1',
      organizationId: orgId,
      routeId: null,
      vehicleId: null as string | null,
      driverId: null as string | null,
      status: PrismaTripStatus.PLANNED,
      origin: 'Mumbai Hub',
      destination: 'Pune Yard',
      plannedDeparture: new Date('2026-12-31T08:00:00Z'),
      expectedArrival: new Date('2026-12-31T12:00:00Z'),
      actualDeparture: null,
      actualArrival: null,
      distanceTravelledKm: null,
      notes: null,
      dataOrigin: PrismaDataOrigin.PRODUCTION,
      createdAt: now,
      vehicle: null,
      driver: null,
    };

    const tTx = {
      trip: {
        create: vi.fn().mockResolvedValue(storedTrip),
        findFirst: vi.fn().mockImplementation(async () => storedTrip),
        update: vi.fn().mockImplementation(async ({ data }) => {
          storedTrip = { ...storedTrip, ...data };
          return storedTrip;
        }),
      },
      vehicle: {
        findFirst: vi.fn().mockResolvedValue({ id: 'veh-p1', status: PrismaVehicleStatus.ACTIVE }),
      },
      driver: {
        findFirst: vi.fn().mockResolvedValue({ id: 'drv-p1', employmentStatus: 'ACTIVE' }),
      },
      tripEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    const tripsService = new TripsService(
      { runInTenantTransaction: vi.fn((_o, fn) => fn(tTx)) } as unknown as PrismaService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
    );

    const planned = await tripsService.createTrip(auth, minTripDto);
    expect(planned.status).toBe(TripStatus.PLANNED);
    expect(planned.vehicleId).toBeNull();
    expect(planned.driverId).toBeNull();
    expect(planned.completeness?.summaryMessage).toContain('Vehicle and driver assignments pending');

    await expect(
      tripsService.updateStatus(auth, planned.id, { status: TripStatus.IN_PROGRESS }),
    ).rejects.toThrow(BadRequestException);

    // Assign vehicle first -> stays PLANNED until driver also attached
    const withVehicle = await tripsService.assignTrip(auth, planned.id, { vehicleId: 'veh-p1' });
    expect(withVehicle.vehicleId).toBe('veh-p1');
    expect(withVehicle.status).toBe(TripStatus.PLANNED);

    // Assign driver later -> auto-promotes to ASSIGNED cleanly
    const assignedTrip = await tripsService.assignTrip(auth, planned.id, { driverId: 'drv-p1' });
    expect(assignedTrip.driverId).toBe('drv-p1');
    expect(assignedTrip.status).toBe(TripStatus.ASSIGNED);
  });

  it('Tests 8-12: Supports independent GPS onboarding, unassigned telemetry ingestion, later mapping reconciliation & 6-state location classification', async () => {
    const now = new Date('2026-12-31T10:00:00Z');
    expect(classifyLocationStatus(null, false, now)).toBe(LocationClassification.NOT_CONFIGURED);
    expect(classifyLocationStatus(null, true, now)).toBe(LocationClassification.UNAVAILABLE);
    expect(classifyLocationStatus(new Date(now.getTime() - 60_000), true, now)).toBe(
      LocationClassification.LIVE,
    );
    expect(classifyLocationStatus(new Date(now.getTime() - 12 * 60_000), true, now)).toBe(
      LocationClassification.STALE,
    );
    expect(classifyLocationStatus(new Date(now.getTime() - 120 * 60_000), true, now)).toBe(
      LocationClassification.LAST_KNOWN,
    );
    expect(classifyLocationStatus(new Date(now.getTime() - 30 * 3600_000), true, now)).toBe(
      LocationClassification.OFFLINE,
    );

    // Unassigned GPS device telemetry must persist telemetryEvent(vehicleId=null) and update device snapshot WITHOUT touching vehicleLocation
    const createEventsMany = vi.fn().mockResolvedValue({ count: 1 });
    const deviceUpdate = vi.fn().mockResolvedValue({});
    const upsertVehicleLocation = vi.fn().mockResolvedValue({});
    const broadcastMock = vi.fn();

    const unmappedTx = {
      gpsDevice: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'dev-unmapped-1',
          vehicleId: null,
          deviceIdentifier: 'TRACK-INDEP-01',
          isSimulated: false,
          dataOrigin: PrismaDataOrigin.PRODUCTION,
          lastTelemetryAt: null,
          integrationConfig: { status: 'ACTIVE', organization: { status: 'ACTIVE' } },
          vehicle: null,
        }),
        update: deviceUpdate,
      },
      telemetryEvent: {
        findUnique: vi.fn().mockResolvedValue(null),
        createMany: createEventsMany,
      },
      vehicleLocation: {
        findUnique: vi.fn(),
        upsert: upsertVehicleLocation,
      },
      integrationConfig: { update: vi.fn().mockResolvedValue({}) },
    };

    const processor = new TelemetryProcessorService(
      { runInTenantTransaction: vi.fn((_o, fn) => fn(unmappedTx)) } as unknown as PrismaService,
      { evaluateTelemetryPoint: vi.fn() } as unknown as GeofencesService,
      { createOrDeduplicate: vi.fn() } as unknown as AlertsService,
      { broadcastTelemetry: broadcastMock } as unknown as TelemetryGateway,
    );

    const outcome = await processor.processReadings(orgId, 'cfg-1', [
      {
        deviceIdentifier: 'TRACK-INDEP-01',
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 36,
        recordedAt: new Date(Date.now() - 60_000).toISOString(),
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      },
    ]);

    expect(outcome.accepted).toBe(1);
    expect(outcome.rejected).toBe(0);
    expect(createEventsMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: [
          expect.objectContaining({
            vehicleId: null,
            deviceId: 'dev-unmapped-1',
            latitude: 19.076,
            longitude: 72.8777,
          }),
        ],
      }),
    );
    expect(deviceUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
          lastLatitude: 19.076,
          lastLongitude: 72.8777,
        }),
      }),
    );
    expect(upsertVehicleLocation).not.toHaveBeenCalled();
    expect(broadcastMock).not.toHaveBeenCalled();

    // Sweeper also transitions unmapped GPS devices ONLINE -> STALE -> OFFLINE safely without vehicleId
    const sweeperTx = {
      gpsDevice: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'dev-unmapped-1',
            vehicleId: null,
            deviceIdentifier: 'TRACK-INDEP-01',
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            lastTelemetryAt: new Date(Date.now() - 45 * 60_000),
            vehicle: null,
          },
        ]),
        update: vi.fn().mockResolvedValue({}),
      },
      auditLog: { create: vi.fn() },
    };
    const sweeper = new MaintenanceSweeperWorker(
      new RedisService({
        driver: 'inline',
        redisUrl: null,
        concurrency: 1,
        offlineSweeperCron: '*/2 * * * *',
        webhookReceiptReaperCron: '*/15 * * * *',
        workersEnabled: false,
      }),
      {
        listActiveOrganizationIdsBatch: vi.fn().mockResolvedValueOnce([orgId]),
        runInTenantTransaction: vi.fn((_o, fn) => fn(sweeperTx)),
      } as unknown as PrismaService,
      { createOrDeduplicate: vi.fn() } as unknown as AlertsService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
    );

    const sweepOutcome = await sweeper.sweepOfflineDevices(new Date(), [orgId]);
    expect(sweepOutcome.markedOffline).toBe(1);
    expect(sweepOutcome.alertsRaised).toBe(0);

    // Later GPS pairing & explicit telemetry reconciliation refuses Demo/Prod mixing and attaches historical pings cleanly when requested
    const pairUpdate = vi.fn().mockResolvedValue({
      id: 'dev-unmapped-1',
      organizationId: orgId,
      integrationConfigId: 'cfg-1',
      vehicleId: 'veh-real',
      deviceIdentifier: 'TRACK-INDEP-01',
      imeiOrSerial: null,
      hardwareModel: 'FMB920',
      lastTelemetryAt: now,
      lastLatitude: 19.076,
      lastLongitude: 72.8777,
      lastSpeedKmh: 36,
      lastHeading: null,
      dataOrigin: PrismaDataOrigin.PRODUCTION,
      isSimulated: false,
      vehicle: { registrationNumber: 'MH12-REAL-01' },
    });
    const telemetryReconcileMany = vi.fn().mockResolvedValue({ count: 1 });
    const locUpsert = vi.fn().mockResolvedValue({});

    const pairTx = {
      gpsDevice: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({
            id: 'dev-unmapped-1',
            organizationId: orgId,
            vehicleId: null,
            deviceIdentifier: 'TRACK-INDEP-01',
            dataOrigin: PrismaDataOrigin.PRODUCTION,
            lastLatitude: 19.076,
            lastLongitude: 72.8777,
            lastSpeedKmh: 36,
            lastHeading: null,
            lastIgnitionOn: true,
            lastOdometerKm: null,
            lastAccuracyMeters: null,
            lastFuelLevelPct: null,
            lastSensorsJson: null,
            lastIngestProtocol: 'WEBHOOK',
            lastDataSource: 'WEBHOOK',
            lastTelemetryAt: now,
            isSimulated: false,
          })
          .mockResolvedValueOnce({
            id: 'dev-unmapped-1',
            organizationId: orgId,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          }),
        update: pairUpdate,
      },
      vehicle: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'veh-real',
          organizationId: orgId,
          dataOrigin: PrismaDataOrigin.PRODUCTION,
        }),
      },
      telemetryEvent: { updateMany: telemetryReconcileMany },
      vehicleLocation: { findUnique: vi.fn().mockResolvedValue(null), upsert: locUpsert },
    };

    const gpsService = new GpsService(
      { runInTenantTransaction: vi.fn((_o, fn) => fn(pairTx)) } as unknown as PrismaService,
      new EncryptionService(),
      {} as EntitlementService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
      {} as TelemetryProcessorService,
    );

    const paired = await gpsService.pairDevice(auth, 'dev-unmapped-1', {
      vehicleId: 'veh-real',
      reconcileUnassignedTelemetry: true,
    });
    expect(paired.vehicleId).toBe('veh-real');
    expect(telemetryReconcileMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ deviceId: 'dev-unmapped-1', vehicleId: null }),
        data: { vehicleId: 'veh-real' },
      }),
    );
    expect(locUpsert).toHaveBeenCalledTimes(1);

    await expect(
      gpsService.pairDevice(auth, 'dev-unmapped-1', { vehicleId: 'veh-real' }),
    ).rejects.toThrow(BadRequestException);
  });

  it('Tests 13-17: Computes empty/incomplete adaptive dashboard metrics & enforces isolated demo provision/cleanup', async () => {
    const emptyTx = {
      vehicle: { findMany: vi.fn().mockResolvedValue([]) },
      driver: { findMany: vi.fn().mockResolvedValue([]) },
      trip: { findMany: vi.fn().mockResolvedValue([]) },
      gpsDevice: { findMany: vi.fn().mockResolvedValue([]) },
      alert: { count: vi.fn().mockResolvedValue(0) },
      fuelRecord: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { liters: null, costAmount: null } }),
        count: vi.fn().mockResolvedValue(0),
      },
      maintenanceRecord: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { totalCost: null } }),
        count: vi.fn().mockResolvedValue(0),
      },
      maintenanceSchedule: { count: vi.fn().mockResolvedValue(0) },
      telemetryEvent: { count: vi.fn().mockResolvedValue(0) },
      route: { count: vi.fn().mockResolvedValue(0) },
    };

    const dashboardService = new DashboardService({
      runInTenantTransaction: vi.fn((_o, fn) => fn(emptyTx)),
    } as unknown as PrismaService);

    const emptySummary = await dashboardService.getSummary(auth);
    expect(emptySummary.vehicles.total).toBe(0);
    expect(emptySummary.drivers.total).toBe(0);
    expect(emptySummary.gps?.connectedDevices).toBe(0);
    expect(emptySummary.dataClassification?.activeDataMode).toBe('EMPTY');

    // DemoDataService refuses duplicate provision & deletes ONLY DEMONSTRATION rows cleanly
    const deleteCalls: Array<{ table: string; where: unknown }> = [];
    let demoCleared = false;
    const makeDel = (table: string, count: number) =>
      vi.fn().mockImplementation(async ({ where }) => {
        deleteCalls.push({ table, where });
        if (table === 'vehicle') demoCleared = true;
        return { count };
      });
    const makeOriginCount = (prodCount: number, demoCount: number) =>
      vi.fn().mockImplementation(async ({ where }) =>
        where?.dataOrigin === PrismaDataOrigin.DEMONSTRATION ? (demoCleared ? 0 : demoCount) : prodCount,
      );

    const cleanupTx = {
      vehicle: {
        findMany: vi.fn().mockResolvedValue([{ id: 'dv-1' }]),
        deleteMany: makeDel('vehicle', 5),
        count: makeOriginCount(2, 5),
      },
      driver: {
        findMany: vi.fn().mockResolvedValue([{ id: 'dd-1' }]),
        deleteMany: makeDel('driver', 3),
        count: makeOriginCount(1, 3),
      },
      trip: {
        findMany: vi.fn().mockResolvedValue([{ id: 'dt-1' }]),
        deleteMany: makeDel('trip', 4),
        count: makeOriginCount(1, 4),
      },
      route: { deleteMany: makeDel('route', 2), count: vi.fn().mockResolvedValue(0) },
      alert: { deleteMany: makeDel('alert', 1), count: vi.fn().mockResolvedValue(0) },
      tripEvent: { deleteMany: makeDel('tripEvent', 2) },
      telemetryEvent: { deleteMany: makeDel('telemetryEvent', 4), count: vi.fn().mockResolvedValue(0) },
      vehicleLocation: { deleteMany: makeDel('vehicleLocation', 3) },
      gpsDevice: { deleteMany: makeDel('gpsDevice', 5), count: vi.fn().mockResolvedValue(0) },
      fuelRecord: { deleteMany: makeDel('fuelRecord', 1), count: vi.fn().mockResolvedValue(0) },
      maintenanceRecord: { deleteMany: makeDel('maintenanceRecord', 1), count: vi.fn().mockResolvedValue(0) },
      maintenanceSchedule: { deleteMany: makeDel('maintenanceSchedule', 0) },
      vehicleAssignment: { deleteMany: makeDel('vehicleAssignment', 2) },
      integrationConfig: { deleteMany: makeDel('integrationConfig', 1) },
    };

    const demoService = new DemoDataService(
      { runInTenantTransaction: vi.fn((_o, fn) => fn(cleanupTx)) } as unknown as PrismaService,
      new EncryptionService(),
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
    );

    const cleanRes = await demoService.cleanupDemoData(auth);
    expect(cleanRes.removed.vehicles).toBe(5);
    expect(cleanRes.productionRecordsUntouched).toBe(4);
    expect(cleanRes.status.hasDemoData).toBe(false);
    expect(cleanRes.status.hasProductionData).toBe(true);
    for (const c of deleteCalls.filter((x) => !['tripEvent', 'vehicleAssignment'].includes(x.table))) {
      expect(c.where).toMatchObject({
        organizationId: orgId,
        dataOrigin: PrismaDataOrigin.DEMONSTRATION,
      });
    }

    // Double provision throws ConflictException when DEMONSTRATION records already exist
    demoCleared = false;
    await expect(
      demoService.provisionDemoData({ ...auth }),
    ).rejects.toThrow(ConflictException);
  });

  it('Completeness & Inbox: separates regulatory licence issues cleanly from missing optional operational items', async () => {
    const expiredDriverComp = evaluateDriverCompleteness(
      { licenceNumber: null, licenceExpiry: '2025-01-01T00:00:00Z', phone: null, piiRedacted: false },
      new Date('2026-12-31T00:00:00Z'),
    );
    expect(expiredDriverComp.hasRegulatoryRisk).toBe(true);
    expect(expiredDriverComp.status).toBe(CompletenessStatus.INCOMPLETE);

    const gpsUnmappedComp = evaluateGpsDeviceCompleteness({
      vehicleId: null,
      lastTelemetryAt: '2026-12-31T09:59:00Z',
      connectionStatus: DeviceConnectionStatus.ONLINE,
    });
    expect(gpsUnmappedComp.summaryMessage).toBe('GPS device connected — Vehicle mapping pending.');

    const tripNoDriverComp = evaluateTripCompleteness({ vehicleId: 'veh-1', driverId: null });
    expect(tripNoDriverComp.summaryMessage).toBe('Trip planned — Driver assignment pending.');

    const vehPartial = evaluateVehicleCompleteness({
      vehicleType: 'Truck',
      manufacturer: 'Tata',
      model: 'Prima',
      year: 2025,
      assignedDriverId: 'drv-1',
      gpsDeviceCount: 1,
      hasTelemetry: false,
    });
    expect(vehPartial.status).toBe(CompletenessStatus.PENDING_VERIFICATION);

    const inboxTx = {
      vehicle: { findMany: vi.fn().mockResolvedValue([]) },
      driver: { findMany: vi.fn().mockResolvedValue([]) },
      gpsDevice: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'dev-1',
            vehicleId: null,
            deviceIdentifier: 'UNIT-901',
            hardwareModel: 'FMB920',
            lastTelemetryAt: new Date('2026-12-31T09:59:00Z'),
            lastLatitude: 19.07,
            lastLongitude: 72.87,
            dataOrigin: PrismaDataOrigin.PRODUCTION,
            isSimulated: false,
            vehicle: null,
          },
        ]),
      },
      trip: { findMany: vi.fn().mockResolvedValue([]) },
    };
    const inboxService = new OperationsInboxService({
      runInTenantTransaction: vi.fn((_o, fn) => fn(inboxTx)),
    } as unknown as PrismaService);
    const inbox = await inboxService.getInbox(auth);
    expect(inbox.totals.unmappedGpsDevices).toBe(1);
    expect(inbox.items[0]!.category).toBe('UNMAPPED_GPS');
    expect(inbox.items[0]!.dataOrigin).toBe(DataOrigin.PRODUCTION);
  });
});
