import { Injectable } from '@nestjs/common';
import {
  AlertPriority,
  AlertStatus,
  DataOrigin as PrismaDataOrigin,
  DeviceConnectionStatus as PrismaDeviceConnectionStatus,
  TripStatus,
  VehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  classifyLocationStatus,
  CompletenessStatus,
  DashboardSummaryView,
  DeviceConnectionStatus,
  evaluateDriverCompleteness,
  evaluateGpsDeviceCompleteness,
  evaluateTripCompleteness,
  evaluateVehicleCompleteness,
  LocationClassification,
} from '@fleetos/shared-types';
import { computeDeviceConnectionStatus } from '../gps/telemetry-validator';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async getSummary(auth: AuthContext): Promise<DashboardSummaryView> {
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400 * 1000);
    const now = new Date();

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const [
        vehicleRows,
        driverRows,
        tripRows,
        gpsDeviceRows,
        openAlerts,
        criticalAlerts,
        fuelAgg,
        estimatedFuelCount,
        maintAgg,
        upcomingSchedulesCount,
        demoTelemetryCount,
        demoFuelCount,
        demoMaintCount,
        demoAlertCount,
        demoRouteCount,
      ] = await Promise.all([
        tx.vehicle.findMany({
          where: { organizationId: auth.organizationId, status: { not: VehicleStatus.ARCHIVED } },
          select: {
            id: true,
            status: true,
            vehicleType: true,
            manufacturer: true,
            model: true,
            year: true,
            dataOrigin: true,
            insuranceExpiry: true,
            registrationExpiry: true,
            fitnessExpiry: true,
            permitExpiry: true,
            pollutionExpiry: true,
            assignments: {
              where: { isActive: true },
              select: { id: true },
              take: 1,
            },
            gpsDevices: {
              select: { id: true, lastTelemetryAt: true },
            },
            location: {
              select: { recordedAt: true },
            },
          },
        }),
        tx.driver.findMany({
          where: { organizationId: auth.organizationId, archivedAt: null },
          select: {
            id: true,
            userId: true,
            phone: true,
            licenceNumber: true,
            licenceExpiry: true,
            availabilityStatus: true,
            dataOrigin: true,
            assignments: {
              where: { isActive: true },
              select: { id: true },
              take: 1,
            },
          },
        }),
        tx.trip.findMany({
          where: { organizationId: auth.organizationId },
          select: {
            id: true,
            routeId: true,
            vehicleId: true,
            driverId: true,
            status: true,
            dataOrigin: true,
          },
        }),
        tx.gpsDevice.findMany({
          where: { organizationId: auth.organizationId },
          select: {
            id: true,
            vehicleId: true,
            lastTelemetryAt: true,
            dataOrigin: true,
          },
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
        tx.telemetryEvent.count({
          where: {
            organizationId: auth.organizationId,
            isSimulated: true,
          },
        }),
        tx.fuelRecord.count({
          where: {
            organizationId: auth.organizationId,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.maintenanceRecord.count({
          where: {
            organizationId: auth.organizationId,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.alert.count({
          where: {
            organizationId: auth.organizationId,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
        tx.route.count({
          where: {
            organizationId: auth.organizationId,
            dataOrigin: PrismaDataOrigin.DEMONSTRATION,
          },
        }),
      ]);

      let active = 0;
      let inactive = 0;
      let moving = 0;
      let stopped = 0;
      let maintenance = 0;
      let withoutDriver = 0;
      let withoutGps = 0;
      let staleGps = 0;
      let offlineGps = 0;
      let unavailableLocation = 0;
      let lastKnownVehicles = 0;
      let unconfiguredVehicles = 0;
      let vehiclesWithoutLocation = 0;
      let productionVehicles = 0;
      let demonstrationVehicles = 0;

      let completeCount = 0;
      let partialCount = 0;
      let incompleteCount = 0;
      let pendingVerificationCount = 0;
      let regulatoryAlertsCount = 0;

      const countCompleteness = (summary: {
        status: CompletenessStatus;
        hasRegulatoryRisk: boolean;
      }) => {
        if (summary.status === CompletenessStatus.COMPLETE) completeCount += 1;
        else if (summary.status === CompletenessStatus.PARTIAL) partialCount += 1;
        else if (summary.status === CompletenessStatus.INCOMPLETE) incompleteCount += 1;
        else pendingVerificationCount += 1;

        if (summary.hasRegulatoryRisk) regulatoryAlertsCount += 1;
      };

      for (const v of vehicleRows) {
        if (v.status === VehicleStatus.ACTIVE) active += 1;
        else if (v.status === VehicleStatus.INACTIVE) inactive += 1;
        else if (v.status === VehicleStatus.MOVING) moving += 1;
        else if (v.status === VehicleStatus.STOPPED) stopped += 1;
        else if (v.status === VehicleStatus.MAINTENANCE) maintenance += 1;

        if (v.dataOrigin === PrismaDataOrigin.DEMONSTRATION) demonstrationVehicles += 1;
        else productionVehicles += 1;

        const hasDriver = v.assignments.length > 0;
        const deviceCount = v.gpsDevices.length;
        if (!hasDriver) withoutDriver += 1;
        if (deviceCount === 0) withoutGps += 1;

        const latestGpsAt =
          v.location?.recordedAt ??
          v.gpsDevices
            .map((d) => d.lastTelemetryAt)
            .filter((d): d is Date => d !== null)
            .sort((a, b) => b.getTime() - a.getTime())[0] ??
          null;

        const locClass = classifyLocationStatus(latestGpsAt, deviceCount > 0, now);
        if (locClass === LocationClassification.STALE) staleGps += 1;
        else if (locClass === LocationClassification.LAST_KNOWN) {
          lastKnownVehicles += 1;
          offlineGps += 1;
        } else if (locClass === LocationClassification.OFFLINE) {
          offlineGps += 1;
        } else if (locClass === LocationClassification.UNAVAILABLE) {
          unavailableLocation += 1;
          vehiclesWithoutLocation += 1;
        } else if (locClass === LocationClassification.NOT_CONFIGURED) {
          unconfiguredVehicles += 1;
          vehiclesWithoutLocation += 1;
        }

        countCompleteness(
          evaluateVehicleCompleteness(
            {
              vehicleType: v.vehicleType,
              manufacturer: v.manufacturer,
              model: v.model,
              year: v.year,
              assignedDriverId: v.assignments[0]?.id ?? null,
              gpsDeviceCount: deviceCount,
              hasTelemetry: Boolean(latestGpsAt),
              insuranceExpiry: v.insuranceExpiry,
              registrationExpiry: v.registrationExpiry,
              fitnessExpiry: v.fitnessExpiry,
              permitExpiry: v.permitExpiry,
              pollutionExpiry: v.pollutionExpiry,
            },
            now,
          ),
        );
      }

      let availableDrivers = 0;
      let assignedDrivers = 0;
      let unassignedDrivers = 0;
      let incompleteDrivers = 0;
      let demoDrivers = 0;

      for (const d of driverRows) {
        if (d.availabilityStatus === 'AVAILABLE') availableDrivers += 1;
        const isAssigned = d.assignments.length > 0;
        if (isAssigned) assignedDrivers += 1;
        else unassignedDrivers += 1;
        if (d.dataOrigin === PrismaDataOrigin.DEMONSTRATION) demoDrivers += 1;

        const comp = evaluateDriverCompleteness(
          {
            licenceNumber: d.licenceNumber,
            licenceExpiry: d.licenceExpiry,
            phone: d.phone,
            userId: d.userId,
            assignedVehicleId: isAssigned ? d.assignments[0]!.id : null,
            piiRedacted: false,
          },
          now,
        );
        if (comp.status !== CompletenessStatus.COMPLETE) incompleteDrivers += 1;
        countCompleteness(comp);
      }

      let planned = 0;
      let assignedTrips = 0;
      let unassignedTrips = 0;
      let inProgressTrips = 0;
      let delayedTrips = 0;
      let completedTrips = 0;
      let cancelledTrips = 0;
      let demoTrips = 0;

      for (const t of tripRows) {
        if (t.dataOrigin === PrismaDataOrigin.DEMONSTRATION) demoTrips += 1;

        if (t.status === TripStatus.PLANNED) {
          planned += 1;
          if (!t.vehicleId || !t.driverId) unassignedTrips += 1;
        } else if (t.status === TripStatus.ASSIGNED) {
          assignedTrips += 1;
          if (!t.vehicleId || !t.driverId) unassignedTrips += 1;
        } else if (t.status === TripStatus.IN_PROGRESS) {
          inProgressTrips += 1;
        } else if (t.status === TripStatus.DELAYED) {
          delayedTrips += 1;
        } else if (t.status === TripStatus.COMPLETED) {
          completedTrips += 1;
        } else if (t.status === TripStatus.CANCELLED) {
          cancelledTrips += 1;
        }

        if (t.status === TripStatus.PLANNED || t.status === TripStatus.ASSIGNED) {
          countCompleteness(
            evaluateTripCompleteness({
              vehicleId: t.vehicleId,
              driverId: t.driverId,
              routeId: t.routeId,
            }),
          );
        }
      }

      let connectedDevices = 0;
      let disconnectedDevices = 0;
      let unassignedDevices = 0;
      let staleTelemetry = 0;
      let demoDevices = 0;

      for (const gd of gpsDeviceRows) {
        if (gd.dataOrigin === PrismaDataOrigin.DEMONSTRATION) demoDevices += 1;
        if (!gd.vehicleId) unassignedDevices += 1;

        const devStatus = computeDeviceConnectionStatus(gd.lastTelemetryAt, now);
        if (devStatus === DeviceConnectionStatus.ONLINE) connectedDevices += 1;
        else if (devStatus === DeviceConnectionStatus.STALE) staleTelemetry += 1;
        else if (
          devStatus === DeviceConnectionStatus.OFFLINE ||
          devStatus === (PrismaDeviceConnectionStatus.OFFLINE as unknown as DeviceConnectionStatus)
        ) {
          disconnectedDevices += 1;
        }

        countCompleteness(
          evaluateGpsDeviceCompleteness({
            vehicleId: gd.vehicleId,
            lastTelemetryAt: gd.lastTelemetryAt,
            connectionStatus: devStatus,
          }),
        );
      }

      const demonstrationRecordsTotal =
        demonstrationVehicles +
        demoDrivers +
        demoTrips +
        demoDevices +
        demoRouteCount +
        demoFuelCount +
        demoMaintCount +
        demoAlertCount;

      const activeDataMode: 'EMPTY' | 'PRODUCTION_ONLY' | 'DEMO_ONLY' | 'MIXED_ISOLATED' =
        demonstrationRecordsTotal === 0 && productionVehicles === 0 && driverRows.length === 0
          ? 'EMPTY'
          : demonstrationRecordsTotal > 0 && productionVehicles > 0
            ? 'MIXED_ISOLATED'
            : demonstrationRecordsTotal > 0
              ? 'DEMO_ONLY'
              : 'PRODUCTION_ONLY';

      return {
        vehicles: {
          total: active + inactive + moving + stopped + maintenance,
          active,
          inactive,
          moving,
          stopped,
          maintenance,
          withoutDriver,
          withoutGps,
          staleGps,
          offlineGps,
          unavailableLocation,
        },
        drivers: {
          total: driverRows.length,
          available: availableDrivers,
          assigned: assignedDrivers,
          unassigned: unassignedDrivers,
          incompleteProfiles: incompleteDrivers,
        },
        trips: {
          plannedOrAssigned: planned + assignedTrips,
          planned,
          assigned: assignedTrips,
          unassigned: unassignedTrips,
          inProgress: inProgressTrips,
          delayed: delayedTrips,
          completed: completedTrips,
          cancelled: cancelledTrips,
        },
        gps: {
          connectedDevices,
          disconnectedDevices,
          unassignedDevices,
          lastKnownVehicles,
          staleTelemetry,
          vehiclesWithoutLocation,
          unconfiguredVehicles,
        },
        completeness: {
          completeCount,
          partialCount,
          incompleteCount,
          pendingVerificationCount,
          regulatoryAlertsCount,
        },
        dataClassification: {
          activeDataMode,
          productionVehicles,
          demonstrationVehicles,
          demonstrationRecordsTotal,
          simulatedTelemetryEventsCount: demoTelemetryCount,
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
