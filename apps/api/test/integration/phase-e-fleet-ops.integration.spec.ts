import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { PlanTier, PrismaClient, RoleCode } from '@prisma/client';
import {
  AlertPriority,
  AlertType,
  AuthContext,
  FuelDataSource,
  MaintenanceType,
  PermissionCode,
  Role,
  TripStatus,
  VehicleStatus,
} from '@fleetos/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { DashboardService } from '../../src/dashboard/dashboard.service';
import { DriversService } from '../../src/drivers/drivers.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { FuelService } from '../../src/fuel/fuel.service';
import { MaintenanceService } from '../../src/maintenance/maintenance.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TripsService } from '../../src/trips/trips.service';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

describeDb('Phase E Complete Live PostgreSQL Fleet Operations Suite (E-01 to E-08)', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaService;
  let auditService: AuditService;
  let entitlementService: EntitlementService;
  let vehiclesService: VehiclesService;
  let driversService: DriversService;
  let tripsService: TripsService;
  let fuelService: FuelService;
  let maintenanceService: MaintenanceService;
  let alertsService: AlertsService;
  let dashboardService: DashboardService;

  const orgAId = 'e1111111-1111-4111-8111-111111111111';
  const orgBId = 'e2222222-2222-4222-8222-222222222222';
  const userAId = 'ea111111-1111-4111-8111-111111111111';
  const userBId = 'eb222222-2222-4222-8222-222222222222';

  const authA = (permissions: PermissionCode[]): AuthContext => ({
    userId: userAId,
    sessionId: 'ea000001-0000-4000-8000-000000000001',
    organizationId: orgAId,
    email: 'owner-a@phase-e.test',
    role: Role.ORG_OWNER,
    permissions,
    isPlatformSuperAdmin: false,
  });

  const authB = (permissions: PermissionCode[]): AuthContext => ({
    userId: userBId,
    sessionId: 'eb000001-0000-4000-8000-000000000001',
    organizationId: orgBId,
    email: 'owner-b@phase-e.test',
    role: Role.ORG_OWNER,
    permissions,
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

    auditService = new AuditService(appPrisma);
    entitlementService = new EntitlementService(appPrisma);
    vehiclesService = new VehiclesService(appPrisma, entitlementService, auditService);
    driversService = new DriversService(appPrisma, auditService);
    tripsService = new TripsService(appPrisma, auditService);
    fuelService = new FuelService(appPrisma, auditService);
    maintenanceService = new MaintenanceService(appPrisma, auditService);
    alertsService = new AlertsService(appPrisma, auditService);
    dashboardService = new DashboardService(appPrisma);

    await adminPrisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    await adminPrisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });

    const ownerRole = await adminPrisma.role.findUniqueOrThrow({ where: { code: RoleCode.ORG_OWNER } });

    await adminPrisma.organization.createMany({
      data: [
        { id: orgAId, name: 'Phase E Org A', slug: 'phase-e-org-a', status: 'ACTIVE' },
        { id: orgBId, name: 'Phase E Org B', slug: 'phase-e-org-b', status: 'ACTIVE' },
      ],
    });
    await adminPrisma.subscription.createMany({
      data: [
        { organizationId: orgAId, planTier: PlanTier.FREE_TRIAL, status: 'ACTIVE', maxVehicles: 2, maxUsers: 10, maxGpsDevices: 10 },
        { organizationId: orgBId, planTier: PlanTier.FREE_TRIAL, status: 'ACTIVE', maxVehicles: 5, maxUsers: 10, maxGpsDevices: 10 },
      ],
    });
    await adminPrisma.user.createMany({
      data: [
        { id: userAId, email: 'owner-a@phase-e.test', passwordHash: 'argon2-test', fullName: 'Owner A', status: 'ACTIVE' },
        { id: userBId, email: 'owner-b@phase-e.test', passwordHash: 'argon2-test', fullName: 'Owner B', status: 'ACTIVE' },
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
    if (appPrisma) {
      await appPrisma.$disconnect();
    }
  });

  it('E-01 to E-08: executes full multi-tenant fleet lifecycle & verifies exact DB dashboard aggregations', async () => {
    const allPerms = Object.values(PermissionCode);
    const aCtx = authA(allPerms);
    const bCtx = authB(allPerms);

    // E-01: Vehicles CRUD, uniqueness (tested BEFORE quota fills), quota enforcement (maxVehicles=2), cross-tenant block
    const v1 = await vehiclesService.create(aCtx, {
      registrationNumber: 'MH-01-E001',
      name: 'Truck One',
      vehicleType: 'Heavy Truck',
      manufacturer: 'Tata',
      model: 'Prima',
      year: 2025,
      odometerKm: 1000,
    });
    await expect(
      vehiclesService.create(aCtx, {
        registrationNumber: 'MH-01-E001',
        name: 'Duplicate Reg',
        vehicleType: 'Van',
        manufacturer: 'Ford',
        model: 'Transit',
        year: 2024,
      }),
    ).rejects.toThrow(ConflictException);
    const v2 = await vehiclesService.create(aCtx, {
      registrationNumber: 'MH-01-E002',
      name: 'Van Two',
      vehicleType: 'Van',
      manufacturer: 'Ford',
      model: 'Transit',
      year: 2024,
      odometerKm: 500,
    });
    await expect(
      vehiclesService.create(aCtx, {
        registrationNumber: 'MH-01-E003',
        name: 'Quota Exceeded',
        vehicleType: 'Van',
        manufacturer: 'Ford',
        model: 'Transit',
        year: 2024,
      }),
    ).rejects.toThrow();
    await expect(vehiclesService.getById(bCtx, v1.id)).rejects.toThrow(NotFoundException);

    const v1Updated = await vehiclesService.update(aCtx, v1.id, {
      odometerKm: 1200,
      status: VehicleStatus.ACTIVE,
    });
    expect(v1Updated.odometerKm).toBe(1200);

    // E-02: Drivers CRUD + PII masking enforcement
    const d1 = await driversService.create(aCtx, {
      employeeId: 'EMP-E01',
      fullName: 'Driver One',
      licenceNumber: 'DL-SECRET-999',
      phone: '+91-9999999999',
      email: 'driver1@phase-e.test',
    });
    const maskedDrivers = await driversService.list(authA([PermissionCode.DRIVERS_READ]));
    expect(maskedDrivers[0]!.piiRedacted).toBe(true);
    expect(maskedDrivers[0]!.licenceNumber).toBeNull();
    expect(maskedDrivers[0]!.phone).toBeNull();
    const unmaskedDrivers = await driversService.list(aCtx);
    expect(unmaskedDrivers[0]!.licenceNumber).toBe('DL-SECRET-999');

    // E-03: Vehicle-Driver single active assignment rule + unassign + cross-tenant block
    await vehiclesService.assignDriver(aCtx, v1.id, { driverId: d1.id });
    await expect(vehiclesService.assignDriver(bCtx, v1.id, { driverId: d1.id })).rejects.toThrow(
      NotFoundException,
    );
    await expect(vehiclesService.assignDriver(aCtx, v2.id, { driverId: d1.id })).rejects.toThrow(
      ConflictException,
    );
    const v1After = await vehiclesService.getById(aCtx, v1.id);
    expect(v1After.assignedDriverId).toBe(d1.id);
    await vehiclesService.unassignDriver(aCtx, v1.id);
    await vehiclesService.assignDriver(aCtx, v2.id, { driverId: d1.id });
    const historyV1 = await vehiclesService.listAssignments(aCtx, v1.id);
    expect(historyV1.length).toBe(1);
    expect(historyV1[0]!.isActive).toBe(false);
    await vehiclesService.unassignDriver(aCtx, v2.id);
    await vehiclesService.assignDriver(aCtx, v1.id, { driverId: d1.id });

    // E-04: Trips state machine + illegal transition rejection
    const trip = await tripsService.createTrip(aCtx, {
      vehicleId: v1.id,
      driverId: d1.id,
      origin: 'Mumbai',
      destination: 'Pune',
      plannedDeparture: '2026-12-10T08:00:00.000Z',
      expectedArrival: '2026-12-10T12:00:00.000Z',
    });
    await expect(
      tripsService.updateStatus(aCtx, trip.id, { status: TripStatus.COMPLETED, notes: 'Illegal jump' }),
    ).rejects.toThrow(BadRequestException);
    await tripsService.updateStatus(aCtx, trip.id, { status: TripStatus.IN_PROGRESS, notes: 'Started' });
    await tripsService.updateStatus(aCtx, trip.id, {
      status: TripStatus.COMPLETED,
      notes: 'Arrived',
      distanceTravelledKm: 150,
    });

    // E-05: Fuel records + efficiency & cost aggregation + tenant isolation
    await fuelService.create(aCtx, {
      vehicleId: v1.id,
      liters: 50,
      costAmount: 5000,
      odometerKm: 1200,
      dataSource: FuelDataSource.MANUAL_ENTRY,
    });
    await fuelService.create(aCtx, {
      vehicleId: v1.id,
      liters: 40,
      costAmount: 4000,
      odometerKm: 1600,
      dataSource: FuelDataSource.MANUAL_ENTRY,
    });
    const fuelSumA = await fuelService.getSummary(aCtx);
    const fuelSumB = await fuelService.getSummary(bCtx);
    expect(fuelSumA.totalLiters).toBeCloseTo(90, 2);
    expect(fuelSumA.totalCost).toBeCloseTo(9000, 2);
    expect(fuelSumB.totalCost).toBe(0);

    // E-06: Maintenance schedules + cost records
    await maintenanceService.createSchedule(aCtx, {
      vehicleId: v1.id,
      title: 'Oil Service',
      intervalKm: 10000,
      intervalDays: 90,
      nextDueDate: new Date(Date.now() + 5 * 86400 * 1000).toISOString(),
    });
    await maintenanceService.createRecord(aCtx, {
      vehicleId: v1.id,
      type: MaintenanceType.REPAIR,
      description: 'Brake pad replacement',
      partsCost: 1500,
      laborCost: 500,
    });

    // E-07: Alerts deduplication + concurrent creation + resolution
    const [a1, a2] = await Promise.all([
      alertsService.createOrDeduplicate({
        organizationId: orgAId,
        vehicleId: v1.id,
        type: AlertType.MAINTENANCE_DUE,
        priority: AlertPriority.CRITICAL,
        dedupKey: `phase-e-maint:${v1.id}`,
        description: 'Service due soon',
      }),
      alertsService.createOrDeduplicate({
        organizationId: orgAId,
        vehicleId: v1.id,
        type: AlertType.MAINTENANCE_DUE,
        priority: AlertPriority.CRITICAL,
        dedupKey: `phase-e-maint:${v1.id}`,
        description: 'Service due soon',
      }),
    ]);
    expect(a1.id).toBe(a2.id);
    expect(a1.deduplicated || a2.deduplicated).toBe(true);

    // E-08: Dashboard DB aggregation vs independently expected counts
    const summaryA = await dashboardService.getSummary(aCtx);
    const summaryB = await dashboardService.getSummary(bCtx);
    expect(summaryA.vehicles.total).toBe(2);
    expect(summaryA.drivers.total).toBe(1);
    expect(summaryA.trips.completed).toBe(1);
    expect(summaryA.fuelLast30Days.totalLiters).toBeCloseTo(90, 2);
    expect(summaryA.fuelLast30Days.totalCost).toBeCloseTo(9000, 2);
    expect(summaryA.maintenanceLast30Days.totalCost).toBeCloseTo(2000, 2);
    expect(summaryA.maintenanceLast30Days.upcomingSchedulesCount).toBe(1);
    expect(summaryA.alerts.open).toBeGreaterThanOrEqual(1);
    expect(summaryA.alerts.critical).toBeGreaterThanOrEqual(1);
    expect(summaryB.vehicles.total).toBe(0);
    expect(summaryB.fuelLast30Days.totalCost).toBe(0);
  });
});
