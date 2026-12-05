import { Injectable } from '@nestjs/common';
import {
  AlertPriority,
  AlertStatus,
  TripStatus,
  VehicleStatus,
} from '@prisma/client';
import { AuthContext, DashboardSummaryView } from '@fleetos/shared-types';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(auth: AuthContext): Promise<DashboardSummaryView> {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400 * 1000);
    const now = new Date();

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const [
        vehicleGroups,
        totalDrivers,
        availableDrivers,
        tripGroups,
        openAlerts,
        criticalAlerts,
        fuelAgg,
        estimatedFuelCount,
        maintAgg,
        upcomingSchedulesCount,
      ] = await Promise.all([
        tx.vehicle.groupBy({
          by: ['status'],
          where: { organizationId: auth.organizationId, status: { not: VehicleStatus.ARCHIVED } },
          _count: { _all: true },
        }),
        tx.driver.count({ where: { organizationId: auth.organizationId, archivedAt: null } }),
        tx.driver.count({
          where: {
            organizationId: auth.organizationId,
            archivedAt: null,
            availabilityStatus: 'AVAILABLE',
          },
        }),
        tx.trip.groupBy({
          by: ['status'],
          where: { organizationId: auth.organizationId },
          _count: { _all: true },
        }),
        tx.alert.count({
          where: {
            organizationId: auth.organizationId,
            status: { in: [AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED] },
          },
        }),
        tx.alert.count({
          where: {
            organizationId: auth.organizationId,
            status: { in: [AlertStatus.OPEN, AlertStatus.ACKNOWLEDGED] },
            priority: AlertPriority.CRITICAL,
          },
        }),
        tx.fuelRecord.aggregate({
          where: { organizationId: auth.organizationId, recordedAt: { gte: thirtyDaysAgo } },
          _sum: { liters: true, costAmount: true },
        }),
        tx.fuelRecord.count({
          where: {
            organizationId: auth.organizationId,
            recordedAt: { gte: thirtyDaysAgo },
            isEstimated: true,
          },
        }),
        tx.maintenanceRecord.aggregate({
          where: { organizationId: auth.organizationId, servicedAt: { gte: thirtyDaysAgo } },
          _sum: { totalCost: true },
        }),
        tx.maintenanceSchedule.count({
          where: {
            organizationId: auth.organizationId,
            isActive: true,
            nextDueDate: { lte: new Date(now.getTime() + 14 * 86400 * 1000) },
          },
        }),
      ]);

      const vCounts = new Map(vehicleGroups.map((g) => [g.status, g._count._all]));
      const active = vCounts.get(VehicleStatus.ACTIVE) ?? 0;
      const inactive = vCounts.get(VehicleStatus.INACTIVE) ?? 0;
      const moving = vCounts.get(VehicleStatus.MOVING) ?? 0;
      const stopped = vCounts.get(VehicleStatus.STOPPED) ?? 0;
      const maintenance = vCounts.get(VehicleStatus.MAINTENANCE) ?? 0;

      const tCounts = new Map(tripGroups.map((g) => [g.status, g._count._all]));

      return {
        vehicles: {
          total: active + inactive + moving + stopped + maintenance,
          active,
          inactive,
          moving,
          stopped,
          maintenance,
        },
        drivers: {
          total: totalDrivers,
          available: availableDrivers,
        },
        trips: {
          plannedOrAssigned:
            (tCounts.get(TripStatus.PLANNED) ?? 0) + (tCounts.get(TripStatus.ASSIGNED) ?? 0),
          inProgress: tCounts.get(TripStatus.IN_PROGRESS) ?? 0,
          delayed: tCounts.get(TripStatus.DELAYED) ?? 0,
          completed: tCounts.get(TripStatus.COMPLETED) ?? 0,
        },
        alerts: {
          open: openAlerts,
          critical: criticalAlerts,
        },
        fuelLast30Days: {
          totalLiters: Number((fuelAgg._sum.liters ?? 0).toFixed(2)),
          totalCost: Number((fuelAgg._sum.costAmount ?? 0).toFixed(2)),
          containsEstimatedData: estimatedFuelCount > 0,
        },
        maintenanceLast30Days: {
          totalCost: Number((maintAgg._sum.totalCost ?? 0).toFixed(2)),
          upcomingSchedulesCount,
        },
      };
    });
  }
}
