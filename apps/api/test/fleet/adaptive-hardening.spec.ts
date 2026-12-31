import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  DataOrigin as PrismaDataOrigin,
  DeviceConnectionStatus as PrismaDeviceConnectionStatus,
  Prisma,
  TripStatus as PrismaTripStatus,
  VehicleStatus as PrismaVehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  DataOrigin,
  DeviceConnectionStatus,
  PermissionCode,
  Role,
  TripStatus,
} from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { DashboardService } from '../../src/dashboard/dashboard.service';
import { OperationsInboxService } from '../../src/dashboard/operations-inbox.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import {
  resolveVehicleLatestTimestamp,
  selectPrimaryVehicleGpsDevice,
} from '../../src/gps/gps-selection.helper';
import { GpsService } from '../../src/gps/gps.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { DispatchEligibilityService } from '../../src/trips/dispatch-eligibility.service';
import { TripsService } from '../../src/trips/trips.service';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

describe('Adaptive Fleet Hardening — P1 Dispatch/Concurrency & P2 Inbox/GPS/Dashboard/Isolation', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';
  const vehicleId = '33333333-3333-4333-8333-333333333333';
  const driverId = '44444444-4444-4444-8444-444444444444';
  const tripId = '55555555-5555-4555-8555-555555555555';

  const auth: AuthContext = {
    userId,
    sessionId: 'sess-harden-1',
    organizationId: orgId,
    email: 'dispatcher@fleetos.test',
    role: Role.ORG_OWNER,
    permissions: Object.values(PermissionCode),
    isPlatformSuperAdmin: false,
  };

  it('P1-01: DispatchEligibilityService blocks expired licences, invalid licences, inactive drivers & MAINTENANCE vehicles consistently across createTrip, assignTrip & updateStatus + logs failures', async () => {
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const audit = { record: auditRecord } as unknown as AuditService;
    const eligibility = new DispatchEligibilityService();

    const makeBaseTx = (overrides?: {
      vehicle?: Record<string, unknown>;
      driver?: Record<string, unknown>;
      existingTrip?: Record<string, unknown>;
      vehicleAssignment?: Record<string, unknown> | null;
      overlapTrip?: Record<string, unknown> | null;
    }) => {
      return {
        vehicle: {
          findFirst: vi.fn().mockResolvedValue({
            id: vehicleId,
            status: PrismaVehicleStatus.ACTIVE,
            dataOrigin: PrismaDataOrigin.PRODUCTION,
            ...overrides?.vehicle,
          }),
        },
        driver: {
          findFirst: vi.fn().mockResolvedValue({
            id: driverId,
            employmentStatus: 'ACTIVE',
            availabilityStatus: 'AVAILABLE',
            licenceNumber: 'MH14-2026001122',
            licenceExpiry: new Date('2030-01-01T00:00:00Z'),
            dataOrigin: PrismaDataOrigin.PRODUCTION,
            ...overrides?.driver,
          }),
        },
        trip: {
          findFirst: vi.fn().mockImplementation(async ({ where }) => {
            if (where?.id && typeof where.id === 'string') {
              return (
                overrides?.existingTrip ?? {
                  id: tripId,
                  organizationId: orgId,
                  status: PrismaTripStatus.PLANNED,
                  version: 1,
                  vehicleId,
                  driverId,
                  routeId: null,
                  origin: 'Mumbai',
                  destination: 'Pune',
                  plannedDeparture: new Date('2026-12-31T08:00:00Z'),
                  expectedArrival: new Date('2026-12-31T12:00:00Z'),
                  actualDeparture: null,
                  actualArrival: null,
                }
              );
            }
            return overrides?.overlapTrip ?? null;
          }),
        },
        vehicleAssignment: {
          findFirst: vi.fn().mockResolvedValue(overrides?.vehicleAssignment ?? null),
        },
      };
    };

    const runWithTx = (tx: ReturnType<typeof makeBaseTx>) =>
      new TripsService(
        {
          runInTenantTransaction: vi.fn((_o, fn) => fn(tx)),
        } as unknown as PrismaService,
        audit,
        eligibility,
      );

    // Expired driver licence blocks createTrip, assignTrip, AND updateStatus identically and writes failure audit
    const expiredTx = makeBaseTx({
      driver: { licenceExpiry: new Date('2020-01-01T00:00:00Z') },
    });
    const expiredTrips = runWithTx(expiredTx);

    await expect(
      expiredTrips.createTrip(auth, {
        vehicleId,
        driverId,
        origin: 'A',
        destination: 'B',
        plannedDeparture: '2026-12-31T08:00:00Z',
        expectedArrival: '2026-12-31T12:00:00Z',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      expiredTrips.assignTrip(auth, tripId, { vehicleId, driverId }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      expiredTrips.updateStatus(auth, tripId, { status: TripStatus.IN_PROGRESS }),
    ).rejects.toThrow(BadRequestException);

    expect(auditRecord.mock.calls.length).toBeGreaterThanOrEqual(3);

    // MAINTENANCE vehicle and OFF_DUTY driver are blocked
    await expect(
      runWithTx(makeBaseTx({ vehicle: { status: PrismaVehicleStatus.MAINTENANCE } })).assignTrip(
        auth,
        tripId,
        { vehicleId, driverId },
      ),
    ).rejects.toThrow(/MAINTENANCE/);

    await expect(
      runWithTx(makeBaseTx({ driver: { availabilityStatus: 'OFF_DUTY' } })).assignTrip(
        auth,
        tripId,
        { vehicleId, driverId },
      ),
    ).rejects.toThrow(/OFF_DUTY/);

    // Invalid licence format blocks; null licence allowed only for PLANNED and blocked on IN_PROGRESS
    await expect(
      runWithTx(makeBaseTx({ driver: { licenceNumber: '12' } })).assignTrip(auth, tripId, {
        vehicleId,
        driverId,
      }),
    ).rejects.toThrow(/invalid/i);

    await expect(
      runWithTx(makeBaseTx({ driver: { licenceNumber: null } })).updateStatus(auth, tripId, {
        status: TripStatus.IN_PROGRESS,
      }),
    ).rejects.toThrow(/verified driving licence/i);

    // Conflicting permanent assignment & overlapping active trip throw ConflictException
    await expect(
      runWithTx(
        makeBaseTx({
          vehicleAssignment: { driverId: '99999999-9999-4999-8999-999999999999' },
        }),
      ).assignTrip(auth, tripId, { vehicleId, driverId }),
    ).rejects.toThrow(ConflictException);

    await expect(
      runWithTx(
        makeBaseTx({
          overlapTrip: { id: 'other-trip', origin: 'Surat', destination: 'Vadodara' },
        }),
      ).assignTrip(auth, tripId, { vehicleId, driverId }),
    ).rejects.toThrow(ConflictException);

    // Mixing DEMONSTRATION resource with PRODUCTION resource fails closed
    await expect(
      runWithTx(
        makeBaseTx({
          vehicle: { dataOrigin: PrismaDataOrigin.DEMONSTRATION },
          driver: { dataOrigin: PrismaDataOrigin.PRODUCTION },
        }),
      ).assignTrip(auth, tripId, { vehicleId, driverId }),
    ).rejects.toThrow(/mix demonstration and production/i);
  });

  it('P1-02: Enforces expectedVersion, canonical FOR UPDATE lock ordering, and atomic compare-and-swap failure handling', async () => {
    const eligibility = new DispatchEligibilityService();
    const audit = { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService;

    const lockedQueries: string[] = [];
    const lockTx = {
      $queryRaw: vi.fn().mockImplementation(async (strings: TemplateStringsArray) => {
        lockedQueries.push(strings.join('?'));
        return [];
      }),
    };
    await eligibility.lockResources(lockTx as unknown as Prisma.TransactionClient, orgId, {
      vehicleIds: [vehicleId, vehicleId],
      driverIds: [driverId],
      tripId,
    });
    expect(lockedQueries).toHaveLength(3);
    expect(lockedQueries[0]).toContain('"public"."vehicles"');
    expect(lockedQueries[0]).toContain('FOR UPDATE');
    expect(lockedQueries[1]).toContain('"public"."drivers"');
    expect(lockedQueries[2]).toContain('"public"."trips"');

    const updateMany = vi.fn().mockResolvedValue({ count: 0 });
    const casTx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      vehicle: {
        findFirst: vi.fn().mockResolvedValue({
          id: vehicleId,
          status: PrismaVehicleStatus.ACTIVE,
          dataOrigin: PrismaDataOrigin.PRODUCTION,
        }),
      },
      driver: {
        findFirst: vi.fn().mockResolvedValue({
          id: driverId,
          employmentStatus: 'ACTIVE',
          availabilityStatus: 'AVAILABLE',
          licenceNumber: 'MH14-998877',
          licenceExpiry: new Date('2030-01-01T00:00:00Z'),
          dataOrigin: PrismaDataOrigin.PRODUCTION,
        }),
      },
      vehicleAssignment: { findFirst: vi.fn().mockResolvedValue(null) },
      trip: {
        findFirst: vi.fn().mockImplementation(async ({ where }) => {
          if (where?.id && typeof where.id === 'string') {
            return {
              id: tripId,
              organizationId: orgId,
              status: PrismaTripStatus.PLANNED,
              version: 3,
              vehicleId: null,
              driverId: null,
              routeId: null,
              origin: 'Nashik',
              destination: 'Pune',
              plannedDeparture: new Date('2026-12-31T08:00:00Z'),
              expectedArrival: new Date('2026-12-31T12:00:00Z'),
              actualDeparture: null,
              actualArrival: null,
            };
          }
          return null;
        }),
        updateMany,
      },
      tripEvent: { create: vi.fn().mockResolvedValue({}) },
    };

    const trips = new TripsService(
      { runInTenantTransaction: vi.fn((_o, fn) => fn(casTx)) } as unknown as PrismaService,
      audit,
      eligibility,
    );

    // Explicit stale expectedVersion throws ConflictException immediately
    await expect(
      trips.assignTrip(auth, tripId, { vehicleId, driverId, expectedVersion: 2 }),
    ).rejects.toThrow(ConflictException);

    // Simulated concurrent modification losing compare-and-swap (updateMany count=0) throws ConflictException
    await expect(
      trips.assignTrip(auth, tripId, { vehicleId, driverId, expectedVersion: 3 }),
    ).rejects.toThrow(ConflictException);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: tripId, organizationId: orgId, version: 3 }),
        data: expect.objectContaining({ version: { increment: 1 } }),
      }),
    );
  });

  it('P2-01: OperationsInboxService removes take:250 truncation, computes accurate totals beyond 250 records, and paginates/filters/sorts server-side', async () => {
    const vehiclesFindMany = vi.fn().mockResolvedValue(
      Array.from({ length: 300 }, (_, i) => ({
        id: `veh-${String(i).padStart(3, '0')}`,
        registrationNumber: `MH12-HARD-${String(i).padStart(3, '0')}`,
        name: `Hauler ${String(i).padStart(3, '0')}`,
        vehicleType: 'TRUCK',
        manufacturer: 'Tata',
        model: 'Signa',
        year: 2025,
        insuranceExpiry: null,
        registrationExpiry: null,
        fitnessExpiry: null,
        permitExpiry: null,
        pollutionExpiry: null,
        dataOrigin: PrismaDataOrigin.PRODUCTION,
        assignments: [{ driverId: `drv-ok-${i}` }],
        gpsDevices: [], // Creates 300 VEHICLE_WITHOUT_GPS items
        _count: { telemetryEvents: 0 },
      })),
    );

    const inboxTx = {
      gpsDevice: { findMany: vi.fn().mockResolvedValue([]) },
      vehicle: { findMany: vehiclesFindMany },
      driver: { findMany: vi.fn().mockResolvedValue([]) },
      trip: { findMany: vi.fn().mockResolvedValue([]) },
    };

    const inbox = new OperationsInboxService({
      runInTenantTransaction: vi.fn((_o, fn) => fn(inboxTx)),
    } as unknown as PrismaService);

    const page2 = await inbox.getInbox(auth, {
      page: 2,
      limit: 25,
      sortBy: 'title',
      sortOrder: 'asc',
    });

    expect(vehiclesFindMany).toHaveBeenCalledWith(
      expect.not.objectContaining({ take: 250 }),
    );
    expect(page2.totals.all).toBe(300);
    expect(page2.totals.vehiclesWithoutGps).toBe(300);
    expect(page2.items).toHaveLength(25);
    expect(page2.pagination).toEqual({
      page: 2,
      limit: 25,
      totalItems: 300,
      filteredItems: 300,
      totalPages: 12,
      hasNextPage: true,
      hasPrevPage: true,
      sortBy: 'title',
      sortOrder: 'asc',
    });
    expect(page2.items[0]!.title).toContain('MH12-HARD-025');

    // Filtered query updates filteredItems while preserving org-wide totals
    const filtered = await inbox.getInbox(auth, {
      page: 1,
      limit: 10,
      search: 'HARD-29',
    });
    expect(filtered.totals.all).toBe(300);
    expect(filtered.pagination?.filteredItems).toBe(10);
    expect(filtered.items).toHaveLength(10);
  });

  it('P2-02: Deterministic newest GPS selection resists metadata updates on stale devices and cleans/promotes VehicleLocation on unpair', async () => {
    const olderUpdatedLater = {
      id: 'dev-old',
      deviceIdentifier: 'DEV-OLD',
      lastTelemetryAt: new Date('2026-12-31T08:00:00Z'),
      updatedAt: new Date('2026-12-31T10:05:00Z'),
    };
    const newerUpdatedEarlier = {
      id: 'dev-new',
      deviceIdentifier: 'DEV-NEW',
      lastTelemetryAt: new Date('2026-12-31T10:00:00Z'),
      updatedAt: new Date('2026-12-31T10:00:00Z'),
    };
    const neverSeen = {
      id: 'dev-null',
      deviceIdentifier: 'DEV-NULL',
      lastTelemetryAt: null,
      updatedAt: new Date('2026-12-31T11:00:00Z'),
    };

    expect(
      selectPrimaryVehicleGpsDevice([neverSeen, olderUpdatedLater, newerUpdatedEarlier])?.id,
    ).toBe('dev-new');
    expect(
      resolveVehicleLatestTimestamp(new Date('2026-12-31T10:02:00Z'), [olderUpdatedLater])?.toISOString(),
    ).toBe('2026-12-31T10:02:00.000Z');

    // VehiclesService exposes primaryDeviceId from freshest telemetry device even if devices[] is unordered
    const vehTx = {
      vehicle: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: vehicleId,
            organizationId: orgId,
            registrationNumber: 'MH12-GPS-2',
            name: 'Dual Tracker Rig',
            vehicleType: 'TRUCK',
            manufacturer: 'Ashok Leyland',
            model: 'Boss',
            year: 2025,
            fuelType: 'DIESEL',
            odometerKm: 1200,
            status: PrismaVehicleStatus.ACTIVE,
            notes: null,
            dataOrigin: PrismaDataOrigin.PRODUCTION,
            insuranceExpiry: null,
            registrationExpiry: null,
            fitnessExpiry: null,
            permitExpiry: null,
            pollutionExpiry: null,
            createdAt: new Date(),
            updatedAt: new Date(),
            assignments: [],
            gpsDevices: [
              {
                ...olderUpdatedLater,
                connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
              },
              {
                ...newerUpdatedEarlier,
                connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
              },
            ],
            location: null,
          },
        ]),
      },
    };

    const vehiclesService = new VehiclesService(
      { runInTenantTransaction: vi.fn((_o, fn) => fn(vehTx)) } as unknown as PrismaService,
      {} as unknown as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
    );
    const list = await vehiclesService.list(auth);
    expect(list[0]!.primaryDeviceId).toBe('dev-new');
    expect(list[0]!.primaryDeviceIdentifier).toBe('DEV-NEW');
    expect(list[0]!.lastLocationAt).toBe('2026-12-31T10:00:00.000Z');

    // Unpairing the only GPS device deletes stale VehicleLocation rather than leaving phantom telemetry
    const deleteLocation = vi.fn().mockResolvedValue({ count: 1 });
    const gpsUnpairTx = {
      gpsDevice: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'dev-only',
          deviceIdentifier: 'DEV-ONLY',
          vehicleId,
        }),
        update: vi.fn().mockResolvedValue({
          id: 'dev-only',
          organizationId: orgId,
          integrationConfigId: 'cfg-1',
          deviceIdentifier: 'DEV-ONLY',
          vehicleId: null,
          hardwareModel: 'FMB920',
          serialNumber: null,
          simNumber: null,
          connectionStatus: PrismaDeviceConnectionStatus.UNCONFIGURED,
          lastTelemetryAt: null,
          isSimulated: false,
          dataOrigin: PrismaDataOrigin.PRODUCTION,
          createdAt: new Date(),
          updatedAt: new Date(),
          integrationConfig: { providerCode: 'GENERIC_WEBHOOK', name: 'Webhook' },
          vehicle: null,
        }),
        findMany: vi.fn().mockResolvedValue([]),
      },
      vehicleLocation: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn(),
        deleteMany: deleteLocation,
      },
    };

    const gpsService = new GpsService(
      { runInTenantTransaction: vi.fn((_o, fn) => fn(gpsUnpairTx)) } as unknown as PrismaService,
      new EncryptionService(),
      {} as unknown as EntitlementService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
      {} as unknown as TelemetryProcessorService,
    );
    const unpaired = await gpsService.unpairDevice(auth, 'dev-only');
    expect(unpaired.vehicleId).toBeNull();
    expect(deleteLocation).toHaveBeenCalledWith({
      where: { organizationId: orgId, vehicleId, deviceId: 'dev-only' },
    });
  });

  it('P2-03 & P2-04: DashboardService classifies PRODUCTION without vehicles and isolates alerts/fuel/maintenance KPIs from DEMONSTRATION distortion in MIXED mode', async () => {
    const thirtyDaysAgoCutoffCheck = new Date();
    expect(thirtyDaysAgoCutoffCheck).toBeInstanceOf(Date);

    // Case A: Non-UUID / mock-tx fallback where only 1 PLANNED production trip exists (0 vehicles) -> dataMode = PRODUCTION
    const plannedTripOnlyTx = {
      vehicle: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
      driver: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
      trip: {
        findMany: vi.fn().mockResolvedValue([
          {
            status: PrismaTripStatus.PLANNED,
            vehicleId: null,
            driverId: null,
            dataOrigin: PrismaDataOrigin.PRODUCTION,
          },
        ]),
        groupBy: vi.fn().mockResolvedValue([{ status: PrismaTripStatus.PLANNED, _count: 1 }]),
        count: vi.fn().mockResolvedValue(1),
      },
      gpsDevice: { findMany: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
      alert: { groupBy: vi.fn().mockResolvedValue([]), count: vi.fn().mockResolvedValue(0) },
      fuelRecord: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { liters: 0, costAmount: 0 } }),
        count: vi.fn().mockResolvedValue(0),
      },
      maintenanceRecord: {
        aggregate: vi.fn().mockResolvedValue({ _sum: { totalCost: 0 } }),
        count: vi.fn().mockResolvedValue(0),
      },
      maintenanceSchedule: { count: vi.fn().mockResolvedValue(0) },
      telemetryEvent: { count: vi.fn().mockResolvedValue(0) },
      route: { count: vi.fn().mockResolvedValue(0) },
    };

    const dashPlanned = new DashboardService({
      runInTenantTransaction: vi.fn((_o, fn) => fn(plannedTripOnlyTx)),
    } as unknown as PrismaService);
    const summaryPlanned = await dashPlanned.getSummary(auth);
    expect(summaryPlanned.dataClassification?.activeDataMode).toBe('PRODUCTION_ONLY');
    expect(summaryPlanned.dataClassification?.dataMode).toBe('PRODUCTION');
    expect(summaryPlanned.dataClassification?.productionRecordsTotal).toBe(1);
    expect(summaryPlanned.dataClassification?.productionRecordsByCategory?.trips).toBe(1);

    // Case B: MIXED mode isolates DEMONSTRATION fuel/maintenance/alerts into demonstrationAnalytics
    const mixedPrismaTx = {
      vehicle: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'v-prod',
            status: PrismaVehicleStatus.ACTIVE,
            dataOrigin: PrismaDataOrigin.PRODUCTION,
            assignments: [{ driverId: 'd-prod' }],
            gpsDevices: [{ id: 'g-prod', lastTelemetryAt: new Date(), updatedAt: new Date() }],
            location: { recordedAt: new Date(), speedKmh: 45 },
          },
          ...Array.from({ length: 5 }, (_, i) => ({
            id: `v-demo-${i}`,
            status: PrismaVehicleStatus.ACTIVE,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            assignments: [{ driverId: 'd-demo' }],
            gpsDevices: [],
            location: null,
          })),
        ]),
      },
      driver: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'd-prod',
            availabilityStatus: 'AVAILABLE',
            licenceNumber: 'MH14-990011',
            licenceExpiry: new Date('2030-01-01T00:00:00Z'),
            phone: '+919900112233',
            userId: null,
            dataOrigin: PrismaDataOrigin.PRODUCTION,
            assignments: [{ vehicleId: 'v-prod' }],
          },
          {
            id: 'd-demo',
            availabilityStatus: 'AVAILABLE',
            licenceNumber: 'DEMO-1122',
            licenceExpiry: new Date('2030-01-01T00:00:00Z'),
            phone: null,
            userId: null,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
            assignments: [],
          },
        ]),
      },
      trip: {
        findMany: vi.fn().mockResolvedValue([
          {
            status: PrismaTripStatus.PLANNED,
            vehicleId: null,
            driverId: null,
            dataOrigin: PrismaDataOrigin.PRODUCTION,
          },
          {
            status: PrismaTripStatus.COMPLETED,
            vehicleId: 'v-demo-0',
            driverId: 'd-demo',
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        ]),
      },
      gpsDevice: {
        findMany: vi.fn().mockResolvedValue([
          {
            vehicleId: 'v-prod',
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            lastTelemetryAt: new Date(),
            updatedAt: new Date(),
            dataOrigin: PrismaDataOrigin.PRODUCTION,
          },
        ]),
      },
      alert: {
        count: vi.fn().mockImplementation(async ({ where }) => {
          const isDemo = where?.dataOrigin === PrismaDataOrigin.DEMONSTRATION;
          const isCrit = where?.priority === 'CRITICAL';
          if (isDemo) return isCrit ? 2 : 4;
          return isCrit ? 0 : 1;
        }),
      },
      fuelRecord: {
        aggregate: vi.fn().mockImplementation(async ({ where }) => {
          if (where?.dataOrigin === PrismaDataOrigin.DEMONSTRATION) {
            return { _sum: { liters: 300, costAmount: 28500 } };
          }
          return { _sum: { liters: 50, costAmount: 5000 } };
        }),
        count: vi.fn().mockImplementation(async ({ where }) => {
          if (where?.isEstimated) return 0;
          return where?.dataOrigin === PrismaDataOrigin.DEMONSTRATION ? 2 : 1;
        }),
      },
      maintenanceRecord: {
        aggregate: vi.fn().mockImplementation(async ({ where }) => {
          if (where?.dataOrigin === PrismaDataOrigin.DEMONSTRATION) {
            return { _sum: { totalCost: 45000 } };
          }
          return { _sum: { totalCost: 1200 } };
        }),
        count: vi.fn().mockImplementation(async ({ where }) =>
          where?.dataOrigin === PrismaDataOrigin.DEMONSTRATION ? 1 : 1,
        ),
      },
      maintenanceSchedule: { count: vi.fn().mockResolvedValue(0) },
      telemetryEvent: { count: vi.fn().mockResolvedValue(25) },
      route: { count: vi.fn().mockResolvedValue(2) },
    };

    const dashMixed = new DashboardService({
      runInTenantTransaction: vi.fn((_o, fn) => fn(mixedPrismaTx)),
    } as unknown as PrismaService);
    const mixed = await dashMixed.getSummary(auth);

    expect(mixed.dataClassification?.activeDataMode).toBe('MIXED_ISOLATED');
    expect(mixed.dataClassification?.dataMode).toBe('MIXED');
    expect(mixed.dataClassification?.productionRecordsTotal).toBe(7);
    expect(mixed.alerts).toEqual({ open: 1, critical: 0 });
    expect(mixed.fuelLast30Days).toEqual({
      totalLiters: 50,
      totalCost: 5000,
      containsEstimatedData: false,
    });
    expect(mixed.maintenanceLast30Days).toEqual({
      totalCost: 1200,
      upcomingSchedulesCount: 0,
    });
    expect(mixed.dataClassification?.demonstrationAnalytics).toEqual({
      alertsOpen: 4,
      alertsCritical: 2,
      fuelCostLast30Days: 28500,
      maintenanceCostLast30Days: 45000,
    });
  });
});
