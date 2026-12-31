import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { TripStatus as PrismaTripStatus, VehicleStatus as PrismaVehicleStatus } from '@prisma/client';
import {
  AuthContext,
  DataOrigin,
  evaluateTripCompleteness,
  PermissionCode,
  RouteView,
  TripEventView,
  TripStatus,
  TripView,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { isRestrictedDriverCaller, resolveLinkedDriverScope } from '../security/driver-scope';
import { AssignTripDto, CreateRouteDto, CreateTripDto, UpdateTripStatusDto } from './dto/trip.dto';

const DRIVER_SELF_UPDATE_ALLOWED_TARGETS = new Set<TripStatus>([
  TripStatus.IN_PROGRESS,
  TripStatus.DELAYED,
  TripStatus.COMPLETED,
]);

export const ALLOWED_TRIP_TRANSITIONS: Record<TripStatus, readonly TripStatus[]> = {
  [TripStatus.PLANNED]: [TripStatus.ASSIGNED, TripStatus.IN_PROGRESS, TripStatus.CANCELLED],
  [TripStatus.ASSIGNED]: [TripStatus.IN_PROGRESS, TripStatus.DELAYED, TripStatus.CANCELLED],
  [TripStatus.IN_PROGRESS]: [TripStatus.DELAYED, TripStatus.COMPLETED, TripStatus.CANCELLED],
  [TripStatus.DELAYED]: [TripStatus.IN_PROGRESS, TripStatus.COMPLETED, TripStatus.CANCELLED],
  [TripStatus.COMPLETED]: [],
  [TripStatus.CANCELLED]: [],
};

@Injectable()
export class TripsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listRoutes(auth: AuthContext): Promise<RouteView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.route.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        name: row.name,
        originLabel: row.originLabel,
        destinationLabel: row.destinationLabel,
        plannedDistanceKm: row.plannedDistanceKm,
        estimatedDurationMin: row.estimatedDurationMin,
        createdAt: row.createdAt.toISOString(),
      }));
    });
  }

  async createRoute(auth: AuthContext, dto: CreateRouteDto): Promise<RouteView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const created = await tx.route.create({
        data: {
          organizationId: auth.organizationId,
          name: dto.name.trim(),
          originLabel: dto.originLabel.trim(),
          destinationLabel: dto.destinationLabel.trim(),
          plannedDistanceKm: dto.plannedDistanceKm ?? null,
          estimatedDurationMin: dto.estimatedDurationMin ?? null,
        },
      });
      return {
        id: created.id,
        organizationId: created.organizationId,
        name: created.name,
        originLabel: created.originLabel,
        destinationLabel: created.destinationLabel,
        plannedDistanceKm: created.plannedDistanceKm,
        estimatedDurationMin: created.estimatedDurationMin,
        createdAt: created.createdAt.toISOString(),
      };
    });
  }

  async listTrips(auth: AuthContext, statusFilter?: TripStatus): Promise<TripView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      let restrictedDriverId: string | undefined;
      if (
        isRestrictedDriverCaller(auth) &&
        !auth.permissions.includes(PermissionCode.TRIPS_WRITE)
      ) {
        const scope = await resolveLinkedDriverScope(tx, auth);
        if (!scope.driverId) return [];
        restrictedDriverId = scope.driverId;
      }

      const rows = await tx.trip.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(restrictedDriverId ? { driverId: restrictedDriverId } : {}),
          ...(statusFilter ? { status: statusFilter as unknown as PrismaTripStatus } : {}),
        },
        include: {
          vehicle: { select: { registrationNumber: true, name: true } },
          driver: { select: { fullName: true } },
        },
        orderBy: { plannedDeparture: 'desc' },
      });
      return rows.map((row) => this.toTripView(row));
    });
  }

  async createTrip(auth: AuthContext, dto: CreateTripDto): Promise<TripView> {
    const plannedDeparture = new Date(dto.plannedDeparture);
    const expectedArrival = new Date(dto.expectedArrival);
    if (Number.isNaN(plannedDeparture.getTime()) || Number.isNaN(expectedArrival.getTime())) {
      throw new BadRequestException('Invalid plannedDeparture or expectedArrival timestamp.');
    }
    if (expectedArrival <= plannedDeparture) {
      throw new BadRequestException('Expected arrival must be after planned departure.');
    }

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      if (dto.vehicleId) {
        const vehicle = await tx.vehicle.findFirst({
          where: { id: dto.vehicleId, organizationId: auth.organizationId, archivedAt: null },
          select: { id: true, status: true },
        });
        if (!vehicle) throw new NotFoundException('Vehicle not found in organization.');
        if (vehicle.status === PrismaVehicleStatus.ARCHIVED) {
          throw new BadRequestException('Cannot assign an archived vehicle to a trip.');
        }
      }

      if (dto.driverId) {
        const driver = await tx.driver.findFirst({
          where: { id: dto.driverId, organizationId: auth.organizationId, archivedAt: null },
          select: { id: true },
        });
        if (!driver) throw new NotFoundException('Driver not found in organization.');
      }

      if (dto.routeId) {
        const route = await tx.route.findFirst({
          where: { id: dto.routeId, organizationId: auth.organizationId },
          select: { id: true },
        });
        if (!route) throw new NotFoundException('Route not found in organization.');
      }

      const initialStatus =
        dto.vehicleId && dto.driverId ? PrismaTripStatus.ASSIGNED : PrismaTripStatus.PLANNED;
      const created = await tx.trip.create({
        data: {
          organizationId: auth.organizationId,
          routeId: dto.routeId ?? null,
          vehicleId: dto.vehicleId ?? null,
          driverId: dto.driverId ?? null,
          status: initialStatus,
          origin: dto.origin.trim(),
          destination: dto.destination.trim(),
          plannedDeparture,
          expectedArrival,
          notes: dto.notes?.trim() ?? null,
        },
        include: {
          vehicle: { select: { registrationNumber: true, name: true } },
          driver: { select: { fullName: true } },
        },
      });

      const missingParts: string[] = [];
      if (!dto.vehicleId) missingParts.push('vehicle');
      if (!dto.driverId) missingParts.push('driver');

      await tx.tripEvent.create({
        data: {
          organizationId: auth.organizationId,
          tripId: created.id,
          eventType: `TRIP_${initialStatus}`,
          notes:
            missingParts.length > 0
              ? `Trip planned (${missingParts.join(' and ')} assignment pending)`
              : 'Trip initialized with vehicle and driver',
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'TRIP_CREATED',
          resourceType: 'Trip',
          resourceId: created.id,
          metadata: {
            initialStatus,
            hasVehicle: Boolean(dto.vehicleId),
            hasDriver: Boolean(dto.driverId),
          },
        },
        tx,
      );

      return this.toTripView(created);
    });
  }

  async assignTrip(auth: AuthContext, tripId: string, dto: AssignTripDto): Promise<TripView> {
    if (dto.vehicleId === undefined && dto.driverId === undefined) {
      throw new BadRequestException('Provide vehicleId and/or driverId to update trip assignment.');
    }

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.trip.findFirst({
        where: { id: tripId, organizationId: auth.organizationId },
      });
      if (!existing) throw new NotFoundException('Trip not found.');

      const currentStatus = existing.status as unknown as TripStatus;
      if (currentStatus === TripStatus.COMPLETED || currentStatus === TripStatus.CANCELLED) {
        throw new BadRequestException(`Cannot modify assignments for a ${currentStatus} trip.`);
      }

      const nextVehicleId =
        dto.vehicleId !== undefined ? dto.vehicleId : existing.vehicleId;
      const nextDriverId =
        dto.driverId !== undefined ? dto.driverId : existing.driverId;

      if (
        (currentStatus === TripStatus.IN_PROGRESS || currentStatus === TripStatus.DELAYED) &&
        (!nextVehicleId || !nextDriverId)
      ) {
        throw new BadRequestException(
          `Cannot remove vehicle or driver while trip is ${currentStatus}.`,
        );
      }

      if (nextVehicleId) {
        const vehicle = await tx.vehicle.findFirst({
          where: { id: nextVehicleId, organizationId: auth.organizationId, archivedAt: null },
          select: { id: true, status: true },
        });
        if (!vehicle) throw new NotFoundException('Vehicle not found in organization.');
        if (
          vehicle.status === PrismaVehicleStatus.ARCHIVED ||
          vehicle.status === PrismaVehicleStatus.MAINTENANCE
        ) {
          throw new BadRequestException(
            `Vehicle cannot be assigned to trip while status is ${vehicle.status}.`,
          );
        }
      }

      if (nextDriverId) {
        const driver = await tx.driver.findFirst({
          where: { id: nextDriverId, organizationId: auth.organizationId, archivedAt: null },
          select: { id: true, employmentStatus: true },
        });
        if (!driver) throw new NotFoundException('Driver not found in organization.');
        if (driver.employmentStatus && driver.employmentStatus.toUpperCase() !== 'ACTIVE') {
          throw new BadRequestException(
            `Cannot assign driver with employment status "${driver.employmentStatus}".`,
          );
        }
      }

      let nextStatus = existing.status;
      if (currentStatus === TripStatus.PLANNED && nextVehicleId && nextDriverId) {
        nextStatus = PrismaTripStatus.ASSIGNED;
      } else if (currentStatus === TripStatus.ASSIGNED && (!nextVehicleId || !nextDriverId)) {
        nextStatus = PrismaTripStatus.PLANNED;
      }

      const updated = await tx.trip.update({
        where: { id: existing.id },
        data: {
          vehicleId: nextVehicleId ?? null,
          driverId: nextDriverId ?? null,
          status: nextStatus,
        },
        include: {
          vehicle: { select: { registrationNumber: true, name: true } },
          driver: { select: { fullName: true } },
        },
      });

      const changedVehicle = dto.vehicleId !== undefined && dto.vehicleId !== existing.vehicleId;
      const changedDriver = dto.driverId !== undefined && dto.driverId !== existing.driverId;
      const wasReassign =
        (changedVehicle && existing.vehicleId !== null) ||
        (changedDriver && existing.driverId !== null);
      const eventType = wasReassign
        ? 'TRIP_REASSIGNED'
        : changedVehicle && changedDriver
          ? 'TRIP_RESOURCES_ASSIGNED'
          : changedVehicle
            ? 'TRIP_VEHICLE_ASSIGNED'
            : 'TRIP_DRIVER_ASSIGNED';

      await tx.tripEvent.create({
        data: {
          organizationId: auth.organizationId,
          tripId: existing.id,
          eventType,
          notes:
            dto.notes?.trim() ||
            `Updated assignments (vehicle=${nextVehicleId ?? 'unassigned'}, driver=${nextDriverId ?? 'unassigned'})`,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: eventType,
          resourceType: 'Trip',
          resourceId: existing.id,
          metadata: {
            previousVehicleId: existing.vehicleId,
            nextVehicleId,
            previousDriverId: existing.driverId,
            nextDriverId,
          },
        },
        tx,
      );

      return this.toTripView(updated);
    });
  }

  async getTripEvents(auth: AuthContext, tripId: string): Promise<TripEventView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const trip = await tx.trip.findFirst({
        where: { id: tripId, organizationId: auth.organizationId },
        select: { id: true, driverId: true },
      });
      if (!trip) throw new NotFoundException('Trip not found.');

      if (
        isRestrictedDriverCaller(auth) &&
        !auth.permissions.includes(PermissionCode.TRIPS_WRITE)
      ) {
        const scope = await resolveLinkedDriverScope(tx, auth);
        if (!scope.driverId || trip.driverId !== scope.driverId) {
          throw new ForbiddenException('Drivers can only inspect event history for their own trips.');
        }
      }

      const events = await tx.tripEvent.findMany({
        where: { organizationId: auth.organizationId, tripId },
        orderBy: { occurredAt: 'desc' },
        take: 100,
      });

      return events.map((ev) => ({
        id: ev.id,
        tripId: ev.tripId,
        eventType: ev.eventType,
        notes: ev.notes,
        occurredAt: ev.occurredAt.toISOString(),
      }));
    });
  }

  async updateStatus(
    auth: AuthContext,
    tripId: string,
    dto: UpdateTripStatusDto,
  ): Promise<TripView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.trip.findFirst({
        where: { id: tripId, organizationId: auth.organizationId },
      });
      if (!existing) throw new NotFoundException('Trip not found.');

      const hasDispatchWrite = auth.permissions.includes(PermissionCode.TRIPS_WRITE);
      if (!hasDispatchWrite) {
        const scope = await resolveLinkedDriverScope(tx, auth);
        if (!scope.driverId || existing.driverId !== scope.driverId) {
          throw new ForbiddenException('Drivers can only update status for their own assigned trips.');
        }
        if (!DRIVER_SELF_UPDATE_ALLOWED_TARGETS.has(dto.status)) {
          throw new ForbiddenException(
            `Drivers cannot transition trips to ${dto.status}; contact a dispatcher.`,
          );
        }
      }

      const currentStatus = existing.status as unknown as TripStatus;
      const allowedNext = ALLOWED_TRIP_TRANSITIONS[currentStatus];
      if (!allowedNext.includes(dto.status)) {
        throw new BadRequestException(
          `Invalid trip status transition from ${currentStatus} to ${dto.status}.`,
        );
      }

      if (
        dto.status === TripStatus.ASSIGNED ||
        dto.status === TripStatus.IN_PROGRESS ||
        dto.status === TripStatus.DELAYED
      ) {
        if (!existing.vehicleId) {
          throw new BadRequestException(
            `Trip cannot transition to ${dto.status} without an assigned vehicle.`,
          );
        }
        if (!existing.driverId) {
          throw new BadRequestException(
            `Trip cannot transition to ${dto.status} without an assigned driver.`,
          );
        }
        if (typeof tx.vehicle?.findFirst === 'function') {
          const veh = await tx.vehicle.findFirst({
            where: { id: existing.vehicleId, organizationId: auth.organizationId, archivedAt: null },
            select: { status: true },
          });
          if (!veh || veh.status === PrismaVehicleStatus.MAINTENANCE) {
            throw new BadRequestException(
              `Assigned vehicle is unavailable (missing or under MAINTENANCE) for ${dto.status} state.`,
            );
          }
        }
      }

      const now = new Date();
      const updateData = {
        status: dto.status as unknown as PrismaTripStatus,
        ...(dto.status === TripStatus.IN_PROGRESS && !existing.actualDeparture
          ? { actualDeparture: now }
          : {}),
        ...(dto.status === TripStatus.COMPLETED ? { actualArrival: now } : {}),
        ...(dto.distanceTravelledKm !== undefined
          ? { distanceTravelledKm: dto.distanceTravelledKm }
          : {}),
      };

      if (typeof tx.trip.updateMany === 'function') {
        const claimed = await tx.trip.updateMany({
          where: {
            id: existing.id,
            organizationId: auth.organizationId,
            status: existing.status,
          },
          data: updateData,
        });
        if (claimed.count !== 1) {
          throw new ConflictException('Trip status was updated concurrently; refresh and retry.');
        }
      } else {
        await tx.trip.update({
          where: { id: existing.id },
          data: updateData,
        });
      }

      const updated =
        typeof tx.trip.findUniqueOrThrow === 'function'
          ? await tx.trip.findUniqueOrThrow({ where: { id: existing.id } })
          : { ...existing, ...updateData };

      await tx.tripEvent.create({
        data: {
          organizationId: auth.organizationId,
          tripId: existing.id,
          eventType: `STATUS_${dto.status}`,
          notes: dto.notes?.trim() ?? null,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'TRIP_STATUS_UPDATED',
          resourceType: 'Trip',
          resourceId: existing.id,
          metadata: { from: currentStatus, to: dto.status },
        },
        tx,
      );

      return this.toTripView(updated);
    });
  }

  private toTripView(row: {
    id: string;
    organizationId: string;
    routeId: string | null;
    vehicleId: string | null;
    driverId: string | null;
    status: PrismaTripStatus;
    origin: string;
    destination: string;
    plannedDeparture: Date;
    expectedArrival: Date;
    actualDeparture: Date | null;
    actualArrival: Date | null;
    distanceTravelledKm: number | null;
    notes?: string | null;
    dataOrigin?: string;
    createdAt: Date;
    vehicle?: { registrationNumber: string; name: string } | null;
    driver?: { fullName: string } | null;
  }): TripView {
    return {
      id: row.id,
      organizationId: row.organizationId,
      routeId: row.routeId,
      vehicleId: row.vehicleId ?? null,
      vehicleRegistration: row.vehicle?.registrationNumber ?? null,
      vehicleName: row.vehicle?.name ?? null,
      driverId: row.driverId,
      driverName: row.driver?.fullName ?? null,
      status: row.status as unknown as TripStatus,
      origin: row.origin,
      destination: row.destination,
      plannedDeparture: row.plannedDeparture.toISOString(),
      expectedArrival: row.expectedArrival.toISOString(),
      actualDeparture: row.actualDeparture?.toISOString() ?? null,
      actualArrival: row.actualArrival?.toISOString() ?? null,
      distanceTravelledKm: row.distanceTravelledKm,
      notes: row.notes ?? null,
      dataOrigin: (row.dataOrigin as DataOrigin | undefined) ?? DataOrigin.PRODUCTION,
      completeness: evaluateTripCompleteness({
        vehicleId: row.vehicleId,
        driverId: row.driverId,
        routeId: row.routeId,
      }),
      createdAt: row.createdAt.toISOString(),
    };
  }
}
