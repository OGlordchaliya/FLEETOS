import { BadRequestException } from '@nestjs/common';
import { MaintenanceStatus as PrismaMaintenanceStatus, MaintenanceType as PrismaMaintenanceType, TripStatus as PrismaTripStatus } from '@prisma/client';
import { AuthContext, MaintenanceType, PermissionCode, Role, TripStatus } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { computeFuelSummary } from '../../src/fuel/fuel.service';
import { MaintenanceService } from '../../src/maintenance/maintenance.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TripsService } from '../../src/trips/trips.service';

describe('Trips State Machine, Fuel Calculations, and Maintenance Costs', () => {
  const auth: AuthContext = {
    userId: 'u-1',
    sessionId: 's-1',
    organizationId: '11111111-1111-1111-1111-111111111111',
    email: 'ops@acme.com',
    role: Role.OPERATIONS_MANAGER,
    permissions: [
      PermissionCode.TRIPS_WRITE,
      PermissionCode.MAINTENANCE_WRITE,
    ],
    isPlatformSuperAdmin: false,
  };

  it('rejects invalid transition from COMPLETED back to IN_PROGRESS', async () => {
    const tx = {
      trip: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'trip-1',
          organizationId: auth.organizationId,
          status: PrismaTripStatus.COMPLETED,
        }),
      },
    };
    const prisma = {
      runInTenantTransaction: vi.fn((_orgId: string, fn: (t: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    } as unknown as PrismaService;

    const tripsService = new TripsService(prisma, { record: vi.fn() } as unknown as AuditService);

    await expect(
      tripsService.updateStatus(auth, 'trip-1', { status: TripStatus.IN_PROGRESS }),
    ).rejects.toThrow(BadRequestException);
  });

  it('calculates fuel efficiency, cost per km, and flags estimated records', () => {
    const summary = computeFuelSummary([
      { vehicleId: 'v1', liters: 50, costAmount: 75, odometerKm: 10000, isEstimated: false },
      { vehicleId: 'v1', liters: 50, costAmount: 75, odometerKm: 10500, isEstimated: true },
    ]);

    expect(summary.totalLiters).toBe(100);
    expect(summary.totalCost).toBe(150);
    expect(summary.totalDistanceKm).toBe(500);
    expect(summary.averageKmPerLiter).toBe(5);
    expect(summary.costPerKm).toBe(0.3);
    expect(summary.containsEstimatedData).toBe(true);
  });

  it('calculates maintenance totalCost server-side from partsCost + laborCost', async () => {
    const createRecordMock = vi.fn().mockImplementation(async ({ data }) => ({
      id: 'maint-1',
      organizationId: data.organizationId,
      vehicleId: data.vehicleId,
      scheduleId: null,
      type: PrismaMaintenanceType.REPAIR,
      status: PrismaMaintenanceStatus.COMPLETED,
      description: data.description,
      serviceProvider: data.serviceProvider,
      partsCost: data.partsCost,
      laborCost: data.laborCost,
      totalCost: data.totalCost,
      downtimeHours: data.downtimeHours,
      servicedAt: data.servicedAt,
    }));

    const tx = {
      vehicle: {
        findFirst: vi.fn().mockResolvedValue({ id: 'v1', odometerKm: 12000 }),
      },
      maintenanceRecord: {
        create: createRecordMock,
      },
    };
    const prisma = {
      runInTenantTransaction: vi.fn((_orgId: string, fn: (t: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    } as unknown as PrismaService;

    const maintenanceService = new MaintenanceService(
      prisma,
      { record: vi.fn() } as unknown as AuditService,
    );

    const record = await maintenanceService.createRecord(auth, {
      vehicleId: 'v1',
      type: MaintenanceType.REPAIR,
      description: 'Alternator replacement',
      partsCost: 210.5,
      laborCost: 89.5,
    });

    expect(record.totalCost).toBe(300);
  });
});
