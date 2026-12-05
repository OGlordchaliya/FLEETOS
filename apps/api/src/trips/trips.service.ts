import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { TripStatus as PrismaTripStatus } from '@prisma/client';
import {
  AuthContext,
  RouteView,
  TripStatus,
  TripView,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateRouteDto, CreateTripDto, UpdateTripStatusDto } from './dto/trip.dto';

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
      const rows = await tx.trip.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(statusFilter ? { status: statusFilter as unknown as PrismaTripStatus } : {}),
        },
        orderBy: { plannedDeparture: 'desc' },
      });
      return rows.map((row) => this.toTripView(row));
    });
  }

  async createTrip(auth: AuthContext, dto: CreateTripDto): Promise<TripView> {
    const plannedDeparture = new Date(dto.plannedDeparture);
    const expectedArrival = new Date(dto.expectedArrival);
    if (expectedArrival <= plannedDeparture) {
      throw new BadRequestException('Expected arrival must be after planned departure.');
    }

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const vehicle = await tx.vehicle.findFirst({
        where: { id: dto.vehicleId, organizationId: auth.organizationId, archivedAt: null },
        select: { id: true },
      });
      if (!vehicle) throw new NotFoundException('Vehicle not found in organization.');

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

      const initialStatus = dto.driverId ? PrismaTripStatus.ASSIGNED : PrismaTripStatus.PLANNED;
      const created = await tx.trip.create({
        data: {
          organizationId: auth.organizationId,
          routeId: dto.routeId ?? null,
          vehicleId: dto.vehicleId,
          driverId: dto.driverId ?? null,
          status: initialStatus,
          origin: dto.origin.trim(),
          destination: dto.destination.trim(),
          plannedDeparture,
          expectedArrival,
          notes: dto.notes?.trim() ?? null,
        },
      });

      await tx.tripEvent.create({
        data: {
          organizationId: auth.organizationId,
          tripId: created.id,
          eventType: `TRIP_${initialStatus}`,
          notes: 'Trip initialized',
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'TRIP_CREATED',
          resourceType: 'Trip',
          resourceId: created.id,
        },
        tx,
      );

      return this.toTripView(created);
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

      const currentStatus = existing.status as unknown as TripStatus;
      const allowedNext = ALLOWED_TRIP_TRANSITIONS[currentStatus];
      if (!allowedNext.includes(dto.status)) {
        throw new BadRequestException(
          `Invalid trip status transition from ${currentStatus} to ${dto.status}.`,
        );
      }

      const now = new Date();
      const updated = await tx.trip.update({
        where: { id: existing.id },
        data: {
          status: dto.status as unknown as PrismaTripStatus,
          ...(dto.status === TripStatus.IN_PROGRESS && !existing.actualDeparture
            ? { actualDeparture: now }
            : {}),
          ...(dto.status === TripStatus.COMPLETED ? { actualArrival: now } : {}),
          ...(dto.distanceTravelledKm !== undefined
            ? { distanceTravelledKm: dto.distanceTravelledKm }
            : {}),
        },
      });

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
    vehicleId: string;
    driverId: string | null;
    status: PrismaTripStatus;
    origin: string;
    destination: string;
    plannedDeparture: Date;
    expectedArrival: Date;
    actualDeparture: Date | null;
    actualArrival: Date | null;
    distanceTravelledKm: number | null;
    createdAt: Date;
  }): TripView {
    return {
      id: row.id,
      organizationId: row.organizationId,
      routeId: row.routeId,
      vehicleId: row.vehicleId,
      driverId: row.driverId,
      status: row.status as unknown as TripStatus,
      origin: row.origin,
      destination: row.destination,
      plannedDeparture: row.plannedDeparture.toISOString(),
      expectedArrival: row.expectedArrival.toISOString(),
      actualDeparture: row.actualDeparture?.toISOString() ?? null,
      actualArrival: row.actualArrival?.toISOString() ?? null,
      distanceTravelledKm: row.distanceTravelledKm,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
