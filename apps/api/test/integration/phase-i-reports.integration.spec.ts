import { PlanTier, PrismaClient, RoleCode } from '@prisma/client';
import {
  AlertPriority,
  AlertType,
  AuthContext,
  FuelDataSource,
  MaintenanceType,
  PermissionCode,
  ReportType,
  Role,
  TripStatus,
} from '@fleetos/shared-types';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { DriversService } from '../../src/drivers/drivers.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { FuelService } from '../../src/fuel/fuel.service';
import { MaintenanceService } from '../../src/maintenance/maintenance.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { ReportsService } from '../../src/reports/reports.service';
import { TripsService } from '../../src/trips/trips.service';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

describeDb('Phase I Live PostgreSQL Report Accuracy & Cross-Tenant Isolation (I-03, I-04)', () => {
  let adminPrisma: PrismaClient;
  let appPrisma: PrismaService;
  let reportsService: ReportsService;

  const orgAId = 'f1111111-1111-4111-8111-111111111111';
  const orgBId = 'f2222222-2222-4222-8222-222222222222';
  const userAId = 'fa111111-1111-4111-8111-111111111111';
  const userBId = 'fb222222-2222-4222-8222-222222222222';

  const makeAuth = (orgId: string, userId: string, email: string): AuthContext => ({
    userId,
    sessionId: 'fa000001-0000-4000-8000-000000000001',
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
    const vehicles = new VehiclesService(appPrisma, entitlements, audit);
    const drivers = new DriversService(appPrisma, audit);
    const trips = new TripsService(appPrisma, audit);
    const fuel = new FuelService(appPrisma, audit);
    const maint = new MaintenanceService(appPrisma, audit);
    const alerts = new AlertsService(appPrisma, audit);
    reportsService = new ReportsService(appPrisma, audit);

    await adminPrisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
    await adminPrisma.user.deleteMany({ where: { id: { in: [userAId, userBId] } } });

    const ownerRole = await adminPrisma.role.findUniqueOrThrow({ where: { code: RoleCode.ORG_OWNER } });
    await adminPrisma.organization.createMany({
      data: [
        { id: orgAId, name: 'Phase I Org A', slug: 'phase-i-org-a', status: 'ACTIVE' },
        { id: orgBId, name: 'Phase I Org B', slug: 'phase-i-org-b', status: 'ACTIVE' },
      ],
    });
    await adminPrisma.subscription.createMany({
      data: [
        { organizationId: orgAId, planTier: PlanTier.FREE_TRIAL, status: 'ACTIVE', maxVehicles: 5, maxUsers: 5, maxGpsDevices: 5 },
        { organizationId: orgBId, planTier: PlanTier.FREE_TRIAL, status: 'ACTIVE', maxVehicles: 5, maxUsers: 5, maxGpsDevices: 5 },
      ],
    });
    await adminPrisma.user.createMany({
      data: [
        { id: userAId, email: 'owner-a@phase-i.test', passwordHash: 'argon2-test', fullName: 'Owner A', status: 'ACTIVE' },
        { id: userBId, email: 'owner-b@phase-i.test', passwordHash: 'argon2-test', fullName: 'Owner B', status: 'ACTIVE' },
      ],
    });
    await adminPrisma.organizationMembership.createMany({
      data: [
        { organizationId: orgAId, userId: userAId, roleId: ownerRole.id, status: 'ACTIVE' },
        { organizationId: orgBId, userId: userBId, roleId: ownerRole.id, status: 'ACTIVE' },
      ],
    });

    const ctxA = makeAuth(orgAId, userAId, 'owner-a@phase-i.test');
    const v1 = await vehicles.create(ctxA, {
      registrationNumber: 'KA-01-I100',
      name: 'Report Rig',
      vehicleType: 'Truck',
      manufacturer: 'Volvo',
      model: 'FH',
      year: 2025,
      odometerKm: 5000,
    });
    const d1 = await drivers.create(ctxA, {
      employeeId: 'DRV-I100',
      fullName: 'Safety Driver',
      licenceNumber: 'DL-I100',
      phone: '+91-9000000001',
      email: 'drv@phase-i.test',
    });

    const now = new Date();
    const trip = await trips.createTrip(ctxA, {
      vehicleId: v1.id,
      driverId: d1.id,
      origin: 'Bengaluru',
      destination: 'Chennai',
      plannedDeparture: new Date(now.getTime() - 6 * 3600 * 1000).toISOString(),
      expectedArrival: new Date(now.getTime() - 2 * 3600 * 1000).toISOString(),
    });
    await trips.updateStatus(ctxA, trip.id, { status: TripStatus.IN_PROGRESS, notes: 'Started' });
    await trips.updateStatus(ctxA, trip.id, {
      status: TripStatus.COMPLETED,
      notes: 'Done',
      distanceTravelledKm: 200,
    });

    // Deterministic fuel = 1200, maintenance = 800 (total = 2000 over 200 km => costPerKm = 10.00)
    await fuel.create(ctxA, {
      vehicleId: v1.id,
      liters: 12,
      costAmount: 1200,
      odometerKm: 5200,
      dataSource: FuelDataSource.MANUAL_ENTRY,
    });
    await maint.createRecord(ctxA, {
      vehicleId: v1.id,
      type: MaintenanceType.PREVENTIVE,
      description: 'Scheduled check',
      partsCost: 500,
      laborCost: 300,
    });

    await alerts.createOrDeduplicate({
      organizationId: orgAId,
      vehicleId: v1.id,
      driverId: d1.id,
      type: AlertType.SPEED_THRESHOLD,
      priority: AlertPriority.HIGH,
      dedupKey: `phase-i-spd:${v1.id}`,
      description: 'Speed exceeded',
    });
    await alerts.createOrDeduplicate({
      organizationId: orgAId,
      vehicleId: v1.id,
      driverId: d1.id,
      type: AlertType.GEOFENCE_EXIT,
      priority: AlertPriority.MEDIUM,
      dedupKey: `phase-i-gf:${v1.id}`,
      description: 'Left depot zone',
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

  it('reconciles COST_PER_KM, DRIVER_SAFETY, FLEET_UTILIZATION, FUEL_EXPENSES & MAINTENANCE_EXPENSES against real DB rows and isolates tenants', async () => {
    const ctxA = makeAuth(orgAId, userAId, 'owner-a@phase-i.test');
    const ctxB = makeAuth(orgBId, userBId, 'owner-b@phase-i.test');
    const filters = {
      from: new Date(Date.now() - 2 * 86400 * 1000).toISOString(),
      to: new Date(Date.now() + 86400 * 1000).toISOString(),
    };

    const costA = await reportsService.generateReport(ctxA, ReportType.COST_PER_KM, filters);
    expect(costA.rows).toHaveLength(1);
    expect(costA.rows[0]).toMatchObject({
      registrationNumber: 'KA-01-I100',
      distanceKm: 200,
      fuelCost: 1200,
      maintenanceCost: 800,
      totalCost: 2000,
      costPerKm: 10,
    });
    expect(costA.summary.totalCost).toBe(2000);
    expect(costA.summary.totalDistanceKm).toBe(200);

    const safetyA = await reportsService.generateReport(ctxA, ReportType.DRIVER_SAFETY, filters);
    expect(safetyA.rows).toHaveLength(1);
    expect(safetyA.rows[0]).toMatchObject({
      employeeId: 'DRV-I100',
      tripCount: 1,
      distanceKm: 200,
      speedingAlerts: 1,
      geofenceBreaches: 1,
      totalAlerts: 2,
    });
    expect(safetyA.summary.totalSpeedingAlerts).toBe(1);

    const utilA = await reportsService.generateReport(ctxA, ReportType.FLEET_UTILIZATION, filters);
    expect(utilA.rows[0]).toMatchObject({ tripCount: 1, distanceTravelledKm: 200 });

    const fuelA = await reportsService.generateReport(ctxA, ReportType.FUEL_EXPENSES, filters);
    expect(fuelA.summary.totalCost).toBe(1200);
    expect(fuelA.summary.totalLiters).toBe(12);

    const maintA = await reportsService.generateReport(ctxA, ReportType.MAINTENANCE_EXPENSES, filters);
    expect(maintA.summary.totalCost).toBe(800);

    // Tenant B MUST receive zero rows/totals across every report type
    const costB = await reportsService.generateReport(ctxB, ReportType.COST_PER_KM, filters);
    expect(costB.rows).toHaveLength(0);
    expect(costB.summary.totalCost).toBe(0);
    const safetyB = await reportsService.generateReport(ctxB, ReportType.DRIVER_SAFETY, filters);
    expect(safetyB.rows).toHaveLength(0);
    expect(safetyB.summary.totalSpeedingAlerts).toBe(0);
  });
});
