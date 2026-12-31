import { Injectable } from '@nestjs/common';
import { TripStatus, VehicleStatus } from '@prisma/client';
import {
  AuthContext,
  CompletenessIssueSeverity,
  CompletenessStatus,
  DataOrigin,
  evaluateDriverCompleteness,
  evaluateGpsDeviceCompleteness,
  evaluateTripCompleteness,
  evaluateVehicleCompleteness,
  InboxItemView,
  InboxSortField,
  PermissionCode,
  UnassignedInboxView,
} from '@fleetos/shared-types';
import {
  resolveVehicleLatestTimestamp,
  sortGpsDevicesByFreshness,
} from '../gps/gps-selection.helper';
import { computeDeviceConnectionStatus } from '../gps/telemetry-validator';
import { PrismaService } from '../prisma/prisma.service';
import type { InboxQueryDto } from './dto/dashboard.dto';

const SEVERITY_RANK: Record<CompletenessIssueSeverity, number> = {
  [CompletenessIssueSeverity.REGULATORY_RISK]: 3,
  [CompletenessIssueSeverity.OPERATIONAL_WARNING]: 2,
  [CompletenessIssueSeverity.INFO]: 1,
};

@Injectable()
export class OperationsInboxService {
  constructor(private readonly prisma: PrismaService) {}

  async getInbox(auth: AuthContext, query?: InboxQueryDto): Promise<UnassignedInboxView> {
    const now = new Date();
    const canViewDriverPii = auth.permissions.includes(PermissionCode.DRIVERS_PII_READ);
    const page = Math.max(1, Number(query?.page ?? 1));
    const limit = Math.min(100, Math.max(1, Number(query?.limit ?? 50)));
    const sortBy: InboxSortField = query?.sortBy ?? 'severity';
    const sortOrder: 'asc' | 'desc' = query?.sortOrder ?? 'desc';
    const searchNeedle = query?.search?.trim().toLowerCase() ?? '';

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      // Load active pending entities without silent 250-record truncation; sort devices deterministically by telemetry freshness.
      const [vehicles, drivers, devices, trips] = await Promise.all([
        tx.vehicle.findMany({
          where: { organizationId: auth.organizationId, status: { not: VehicleStatus.ARCHIVED } },
          include: {
            assignments: { where: { isActive: true }, select: { driverId: true }, take: 1 },
            gpsDevices: {
              select: { id: true, lastTelemetryAt: true, updatedAt: true },
              orderBy: [
                { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
                { updatedAt: 'desc' },
                { id: 'desc' },
              ],
            },
            location: { select: { recordedAt: true } },
          },
          orderBy: { createdAt: 'desc' },
        }),
        tx.driver.findMany({
          where: { organizationId: auth.organizationId, archivedAt: null },
          include: {
            assignments: { where: { isActive: true }, select: { vehicleId: true }, take: 1 },
          },
          orderBy: { createdAt: 'desc' },
        }),
        tx.gpsDevice.findMany({
          where: { organizationId: auth.organizationId },
          include: { vehicle: { select: { registrationNumber: true } } },
          orderBy: [
            { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
            { updatedAt: 'desc' },
            { id: 'desc' },
          ],
        }),
        tx.trip.findMany({
          where: {
            organizationId: auth.organizationId,
            status: { in: [TripStatus.PLANNED, TripStatus.ASSIGNED] },
          },
          include: {
            vehicle: { select: { registrationNumber: true } },
            driver: { select: { fullName: true } },
          },
          orderBy: { plannedDeparture: 'asc' },
        }),
      ]);

      const items: InboxItemView[] = [];
      let unmappedGpsDevices = 0;
      let vehiclesWithoutDriver = 0;
      let vehiclesWithoutGps = 0;
      let unassignedDrivers = 0;
      let unassignedTrips = 0;
      let incompleteProfiles = 0;
      let regulatoryRisks = 0;

      for (const dev of sortGpsDevicesByFreshness(devices)) {
        const status = computeDeviceConnectionStatus(dev.lastTelemetryAt, now);
        const comp = evaluateGpsDeviceCompleteness({
          vehicleId: dev.vehicleId,
          lastTelemetryAt: dev.lastTelemetryAt,
          connectionStatus: status,
        });
        const origin = (dev.dataOrigin as unknown as DataOrigin) ?? DataOrigin.PRODUCTION;

        if (!dev.vehicleId) {
          unmappedGpsDevices += 1;
          items.push({
            id: `gps-unmapped:${dev.id}`,
            entityType: 'GPS_DEVICE',
            entityId: dev.id,
            category: 'UNMAPPED_GPS',
            title: dev.deviceIdentifier,
            subtitle: `${dev.hardwareModel ?? 'GPS Tracker'} · Status: ${status}`,
            status: comp.status,
            severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
            message: comp.summaryMessage,
            actionLabel: 'Map to Vehicle',
            actionHref: '/integrations',
            dataOrigin: origin,
            metadata: {
              hasTelemetry: Boolean(dev.lastTelemetryAt),
              lastLatitude: dev.lastLatitude,
              lastLongitude: dev.lastLongitude,
              lastTelemetryAt: dev.lastTelemetryAt?.toISOString() ?? null,
              isSimulated: dev.isSimulated,
            },
          });
        } else if (!dev.lastTelemetryAt) {
          incompleteProfiles += 1;
          items.push({
            id: `gps-pending:${dev.id}`,
            entityType: 'GPS_DEVICE',
            entityId: dev.id,
            category: 'INCOMPLETE_RECORD',
            title: `${dev.deviceIdentifier} (${dev.vehicle?.registrationNumber ?? 'Paired'})`,
            subtitle: 'Awaiting first telemetry transmission',
            status: CompletenessStatus.PENDING_VERIFICATION,
            severity: CompletenessIssueSeverity.INFO,
            message: comp.summaryMessage,
            actionLabel: 'Verify Connection',
            actionHref: '/integrations',
            dataOrigin: origin,
          });
        }
      }

      for (const veh of vehicles) {
        const assignedDriverId = veh.assignments[0]?.driverId ?? null;
        const deviceCount = veh.gpsDevices.length;
        const latestAt = resolveVehicleLatestTimestamp(veh.location?.recordedAt, veh.gpsDevices);
        const comp = evaluateVehicleCompleteness(
          {
            vehicleType: veh.vehicleType,
            manufacturer: veh.manufacturer,
            model: veh.model,
            year: veh.year,
            assignedDriverId,
            gpsDeviceCount: deviceCount,
            hasTelemetry: Boolean(latestAt),
            insuranceExpiry: veh.insuranceExpiry,
            registrationExpiry: veh.registrationExpiry,
            fitnessExpiry: veh.fitnessExpiry,
            permitExpiry: veh.permitExpiry,
            pollutionExpiry: veh.pollutionExpiry,
          },
          now,
        );
        const origin = (veh.dataOrigin as unknown as DataOrigin) ?? DataOrigin.PRODUCTION;

        if (!assignedDriverId) {
          vehiclesWithoutDriver += 1;
          items.push({
            id: `veh-nodrv:${veh.id}`,
            entityType: 'VEHICLE',
            entityId: veh.id,
            category: 'VEHICLE_WITHOUT_DRIVER',
            title: `${veh.registrationNumber} — ${veh.name}`,
            subtitle: `${veh.manufacturer ?? 'Make pending'} ${veh.model ?? ''}`.trim(),
            status: comp.status,
            severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
            message: 'Vehicle registered — Driver assignment pending.',
            actionLabel: 'Assign Driver',
            actionHref: '/vehicles',
            dataOrigin: origin,
          });
        }

        if (deviceCount === 0) {
          vehiclesWithoutGps += 1;
          items.push({
            id: `veh-nogps:${veh.id}`,
            entityType: 'VEHICLE',
            entityId: veh.id,
            category: 'VEHICLE_WITHOUT_GPS',
            title: `${veh.registrationNumber} — ${veh.name}`,
            subtitle: 'No GPS tracker mapped yet',
            status: comp.status,
            severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
            message: 'Vehicle registered — GPS configuration pending.',
            actionLabel: 'Pair / Onboard GPS',
            actionHref: '/integrations',
            dataOrigin: origin,
          });
        }

        if (comp.hasRegulatoryRisk) {
          regulatoryRisks += 1;
          incompleteProfiles += 1;
          items.push({
            id: `veh-compliance:${veh.id}`,
            entityType: 'VEHICLE',
            entityId: veh.id,
            category: 'INCOMPLETE_RECORD',
            title: `${veh.registrationNumber} — Compliance Renewal`,
            subtitle: veh.name,
            status: CompletenessStatus.INCOMPLETE,
            severity: CompletenessIssueSeverity.REGULATORY_RISK,
            message: 'Vehicle regulatory compliance date expired — renewal required.',
            actionLabel: 'Update Compliance',
            actionHref: '/vehicles',
            dataOrigin: origin,
          });
        } else if (comp.missingFields.includes('vehicleSpecs')) {
          incompleteProfiles += 1;
        }
      }

      for (const drv of drivers) {
        const assignedVehicleId = drv.assignments[0]?.vehicleId ?? null;
        const comp = evaluateDriverCompleteness(
          {
            licenceNumber: canViewDriverPii ? drv.licenceNumber : null,
            licenceExpiry: drv.licenceExpiry,
            phone: canViewDriverPii ? drv.phone : null,
            userId: drv.userId,
            assignedVehicleId,
            piiRedacted: !canViewDriverPii,
          },
          now,
        );
        const origin = (drv.dataOrigin as unknown as DataOrigin) ?? DataOrigin.PRODUCTION;

        if (!assignedVehicleId) {
          unassignedDrivers += 1;
          items.push({
            id: `drv-unassigned:${drv.id}`,
            entityType: 'DRIVER',
            entityId: drv.id,
            category: 'DRIVER_UNASSIGNED',
            title: `${drv.fullName} (${drv.employeeId})`,
            subtitle: `Availability: ${drv.availabilityStatus}`,
            status: comp.status,
            severity: CompletenessIssueSeverity.INFO,
            message: 'Driver registered — Vehicle assignment pending.',
            actionLabel: 'Assign to Vehicle',
            actionHref: '/vehicles',
            dataOrigin: origin,
          });
        }

        if (comp.hasRegulatoryRisk) {
          regulatoryRisks += 1;
          incompleteProfiles += 1;
          items.push({
            id: `drv-reg:${drv.id}`,
            entityType: 'DRIVER',
            entityId: drv.id,
            category: 'INCOMPLETE_RECORD',
            title: `${drv.fullName} (${drv.employeeId})`,
            subtitle: 'Licence verification needed',
            status: CompletenessStatus.INCOMPLETE,
            severity: CompletenessIssueSeverity.REGULATORY_RISK,
            message: comp.summaryMessage,
            actionLabel: 'Update Driver',
            actionHref: '/drivers',
            dataOrigin: origin,
          });
        }
      }

      for (const trip of trips) {
        if (trip.vehicleId && trip.driverId) continue;
        unassignedTrips += 1;
        const comp = evaluateTripCompleteness({
          vehicleId: trip.vehicleId,
          driverId: trip.driverId,
          routeId: trip.routeId,
        });
        const origin = (trip.dataOrigin as unknown as DataOrigin) ?? DataOrigin.PRODUCTION;

        items.push({
          id: `trip-unassigned:${trip.id}`,
          entityType: 'TRIP',
          entityId: trip.id,
          category: 'TRIP_UNASSIGNED',
          title: `${trip.origin} → ${trip.destination}`,
          subtitle: `Planned ${trip.plannedDeparture.toISOString()} · ${
            trip.vehicle?.registrationNumber ?? 'No Vehicle'
          } · ${trip.driver?.fullName ?? 'No Driver'}`,
          status: comp.status,
          severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
          message: comp.summaryMessage,
          actionLabel: 'Assign Resources',
          actionHref: '/trips',
          dataOrigin: origin,
          metadata: {
            vehicleId: trip.vehicleId,
            driverId: trip.driverId,
            status: trip.status,
          },
        });
      }

      const filtered = items.filter((item) => {
        if (query?.category && item.category !== query.category) return false;
        if (query?.entityType && item.entityType !== query.entityType) return false;
        if (query?.severity && item.severity !== query.severity) return false;
        if (query?.dataOrigin && item.dataOrigin !== query.dataOrigin) return false;
        if (searchNeedle) {
          const hay = `${item.title} ${item.subtitle} ${item.message}`.toLowerCase();
          if (!hay.includes(searchNeedle)) return false;
        }
        return true;
      });

      const dir = sortOrder === 'asc' ? 1 : -1;
      const sorted = [...filtered].sort((a, b) => {
        let cmp = 0;
        if (sortBy === 'severity') {
          cmp = (SEVERITY_RANK[a.severity] ?? 0) - (SEVERITY_RANK[b.severity] ?? 0);
        } else if (sortBy === 'title') {
          cmp = a.title.localeCompare(b.title);
        } else if (sortBy === 'category') {
          cmp = a.category.localeCompare(b.category);
        } else if (sortBy === 'entityType') {
          cmp = a.entityType.localeCompare(b.entityType);
        } else if (sortBy === 'dataOrigin') {
          cmp = a.dataOrigin.localeCompare(b.dataOrigin);
        }
        if (cmp !== 0) return cmp * dir;
        return a.id.localeCompare(b.id);
      });

      const totalPages = Math.max(1, Math.ceil(sorted.length / limit));
      const safePage = Math.min(page, totalPages);
      const offset = (safePage - 1) * limit;
      const pagedItems = sorted.slice(offset, offset + limit);

      return {
        generatedAt: now.toISOString(),
        totals: {
          all: items.length,
          unmappedGpsDevices,
          vehiclesWithoutDriver,
          vehiclesWithoutGps,
          unassignedDrivers,
          unassignedTrips,
          incompleteProfiles,
          regulatoryRisks,
        },
        pagination: {
          page: safePage,
          limit,
          totalItems: items.length,
          filteredItems: sorted.length,
          totalPages,
          hasNextPage: safePage < totalPages,
          hasPrevPage: safePage > 1,
          sortBy,
          sortOrder,
        },
        items: pagedItems,
      };
    });
  }
}
