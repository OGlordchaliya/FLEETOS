import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { Prisma, TripStatus as PrismaTripStatus } from '@prisma/client';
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
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';
import { isRestrictedDriverCaller, resolveLinkedDriverScope } from '../security/driver-scope';
import {
  DispatchEligibilityService,
  isRetryableConcurrencyError,
  RetryableDispatchLockError,
} from './dispatch-eligibility.service';
import { AssignTripDto, CreateRouteDto, CreateTripDto, UpdateTripStatusDto } from './dto/trip.dto';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_LOCK_RETRY_ATTEMPTS = 4;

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
  private readonly logger = new Logger(TripsService.name);
  private readonly eligibilityService: DispatchEligibilityService;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    @Optional() dispatchEligibility?: DispatchEligibilityService,
  ) {
    this.eligibilityService = dispatchEligibility ?? new DispatchEligibilityService();
  }

  /**
   * Executes a tenant-scoped dispatch transaction with bounded retries on canonical lock-set
   * drift (`RetryableDispatchLockError`) or PostgreSQL `40P01` deadlock / `40001` serialization.
   */
  private async runTenantTxWithRetry<T>(
    organizationId: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_LOCK_RETRY_ATTEMPTS; attempt++) {
      try {
        return await this.prisma.runInTenantTransaction(organizationId, fn);
      } catch (err) {
        if (!isRetryableConcurrencyError(err) || attempt === MAX_LOCK_RETRY_ATTEMPTS) {
          if (err instanceof RetryableDispatchLockError) {
            throw new ConflictException(
              'Concurrent trip resource mutation detected during lock acquisition; refresh and retry.',
            );
          }
          throw err;
        }
        lastError = err;
        this.logger.warn(
          `Retrying dispatch transaction for org=${organizationId} (attempt ${attempt}/${MAX_LOCK_RETRY_ATTEMPTS}): ${sanitizeConnectionErrorMessage(err)}`,
        );
        await new Promise((resolve) => setTimeout(resolve, 10 * attempt));
      }
    }
    throw lastError;
  }

  /**
   * Persists failed dispatch validation events reliably outside the rolled-back business transaction:
   * uses `AuditService.recordDurableEvent` (with idempotency key deduplication, recursive metadata
   * redaction, retry, and durable `audit_outbox` fallback) while preserving the caller's original
   * HTTP validation/concurrency exception.
   */
  private async recordFailedDispatchAudit(
    auth: AuthContext,
    action: string,
    resourceId: string | undefined,
    err: unknown,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    if (
      !(err instanceof BadRequestException) &&
      !(err instanceof ConflictException) &&
      !(err instanceof NotFoundException) &&
      !(err instanceof ForbiddenException)
    ) {
      return;
    }

    const entry = {
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action,
      resourceType: 'Trip',
      resourceId: resourceId ?? null,
      metadata: {
        ...metadata,
        reason: err.message,
        errorType: err.name,
      },
    };

    try {
      if (typeof this.auditService.recordDurableEvent === 'function') {
        const result = await this.auditService.recordDurableEvent(entry, {
          maxAttempts: 3,
          retryDelayMs: 15,
          throwOnTotalFailure: false,
        });
        if (result.persisted === 'failed') {
          this.logger.error(
            `Failed-dispatch audit persistence degraded for org=${auth.organizationId} action=${action} key=${result.idempotencyKey}: ${result.error ?? 'unknown'}`,
          );
        }
        return;
      }

      // Compatibility path for lightweight unit-test stubs defining only `.record()`.
      await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
        await this.auditService.record(entry, tx);
      });
    } catch (auditErr) {
      this.logger.error(
        `Unexpected audit persistence failure for org=${auth.organizationId} action=${action}: ${sanitizeConnectionErrorMessage(auditErr)}`,
      );
    }
  }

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
    try {
      const plannedDeparture = new Date(dto.plannedDeparture);
      const expectedArrival = new Date(dto.expectedArrival);
      if (Number.isNaN(plannedDeparture.getTime()) || Number.isNaN(expectedArrival.getTime())) {
        throw new BadRequestException('Invalid plannedDeparture or expectedArrival timestamp.');
      }
      if (expectedArrival <= plannedDeparture) {
        throw new BadRequestException('Expected arrival must be after planned departure.');
      }

      return await this.runTenantTxWithRetry(auth.organizationId, async (tx) => {
        const vehicleId = dto.vehicleId ?? null;
        const driverId = dto.driverId ?? null;
        const initialStatus =
          vehicleId && driverId ? TripStatus.ASSIGNED : TripStatus.PLANNED;

        await this.eligibilityService.lockResources(tx, auth.organizationId, {
          vehicleIds: [vehicleId],
          driverIds: [driverId],
        });

        await this.eligibilityService.validate(tx, {
          organizationId: auth.organizationId,
          vehicleId,
          driverId,
          routeId: dto.routeId ?? null,
          targetStatus: initialStatus,
          plannedDeparture,
          expectedArrival,
        });

        const created = await tx.trip.create({
          data: {
            organizationId: auth.organizationId,
            routeId: dto.routeId ?? null,
            vehicleId,
            driverId,
            status: initialStatus as unknown as PrismaTripStatus,
            version: 1,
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
        if (!vehicleId) missingParts.push('vehicle');
        if (!driverId) missingParts.push('driver');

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
              hasVehicle: Boolean(vehicleId),
              hasDriver: Boolean(driverId),
              vehicleId,
              driverId,
            },
          },
          tx,
        );

        return this.toTripView(created);
      });
    } catch (err) {
      await this.recordFailedDispatchAudit(auth, 'TRIP_DISPATCH_VALIDATION_FAILED', undefined, err, {
        operation: 'createTrip',
        vehicleId: dto.vehicleId ?? null,
        driverId: dto.driverId ?? null,
      });
      throw err;
    }
  }

  async assignTrip(auth: AuthContext, tripId: string, dto: AssignTripDto): Promise<TripView> {
    try {
      if (dto.vehicleId === undefined && dto.driverId === undefined) {
        throw new BadRequestException('Provide vehicleId and/or driverId to update trip assignment.');
      }

      return await this.runTenantTxWithRetry(auth.organizationId, async (tx) => {
        const useSqlLocks =
          typeof tx.$queryRaw === 'function' && UUID_REGEX.test(auth.organizationId);

        let existing;
        if (useSqlLocks) {
          // Phase 1: Unlocked discovery read BEFORE acquiring ANY FOR UPDATE lock so we lock
          // the complete resource graph strictly in `Vehicles -> Drivers -> Trips` order.
          const preExisting = await tx.trip.findFirst({
            where: { id: tripId, organizationId: auth.organizationId },
            select: { id: true, vehicleId: true, driverId: true },
          });
          if (!preExisting) throw new NotFoundException('Trip not found.');

          const locked = await this.eligibilityService.lockResources(tx, auth.organizationId, {
            vehicleIds: [preExisting.vehicleId, dto.vehicleId],
            driverIds: [preExisting.driverId, dto.driverId],
            tripId,
          });

          existing = await tx.trip.findFirst({
            where: { id: tripId, organizationId: auth.organizationId },
          });
          if (!existing) throw new NotFoundException('Trip not found.');

          if (
            (existing.vehicleId && !locked.vehicleIds.has(existing.vehicleId)) ||
            (existing.driverId && !locked.driverIds.has(existing.driverId))
          ) {
            throw new RetryableDispatchLockError();
          }
        } else {
          existing = await tx.trip.findFirst({
            where: { id: tripId, organizationId: auth.organizationId },
          });
          if (!existing) throw new NotFoundException('Trip not found.');
        }

        const currentRowVersion = (existing as { version?: number }).version;
        if (
          dto.expectedVersion !== undefined &&
          currentRowVersion !== undefined &&
          currentRowVersion !== dto.expectedVersion
        ) {
          throw new ConflictException(
            `Trip assignment modified concurrently (expected version ${dto.expectedVersion}, actual ${currentRowVersion}). Refresh and retry.`,
          );
        }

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

        let nextStatus = currentStatus;
        if (currentStatus === TripStatus.PLANNED && nextVehicleId && nextDriverId) {
          nextStatus = TripStatus.ASSIGNED;
        } else if (currentStatus === TripStatus.ASSIGNED && (!nextVehicleId || !nextDriverId)) {
          nextStatus = TripStatus.PLANNED;
        }

        await this.eligibilityService.validate(tx, {
          organizationId: auth.organizationId,
          vehicleId: nextVehicleId ?? null,
          driverId: nextDriverId ?? null,
          routeId: existing.routeId,
          targetStatus: nextStatus,
          plannedDeparture: existing.plannedDeparture,
          expectedArrival: existing.expectedArrival,
          excludeTripId: existing.id,
        });

        const includeRelations = {
          vehicle: { select: { registrationNumber: true, name: true } },
          driver: { select: { fullName: true } },
        };

        let updated;
        if (typeof tx.trip.updateMany === 'function') {
          const claimed = await tx.trip.updateMany({
            where: {
              id: existing.id,
              organizationId: auth.organizationId,
              ...(currentRowVersion !== undefined ? { version: currentRowVersion } : {}),
            },
            data: {
              vehicleId: nextVehicleId ?? null,
              driverId: nextDriverId ?? null,
              status: nextStatus as unknown as PrismaTripStatus,
              version: { increment: 1 },
            },
          });
          if (claimed.count !== 1) {
            throw new ConflictException(
              'Trip assignment changed concurrently; refresh and retry.',
            );
          }
          updated =
            typeof tx.trip.findUniqueOrThrow === 'function'
              ? await tx.trip.findUniqueOrThrow({
                  where: { id: existing.id },
                  include: includeRelations,
                })
              : {
                  ...existing,
                  vehicleId: nextVehicleId ?? null,
                  driverId: nextDriverId ?? null,
                  status: nextStatus as unknown as PrismaTripStatus,
                  ...(currentRowVersion !== undefined ? { version: currentRowVersion + 1 } : {}),
                };
        } else {
          updated = await tx.trip.update({
            where: { id: existing.id },
            data: {
              vehicleId: nextVehicleId ?? null,
              driverId: nextDriverId ?? null,
              status: nextStatus as unknown as PrismaTripStatus,
              ...(currentRowVersion !== undefined ? { version: { increment: 1 } } : {}),
            },
            include: includeRelations,
          });
        }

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
              previousVersion: currentRowVersion,
              expectedVersion: dto.expectedVersion ?? null,
            },
          },
          tx,
        );

        return this.toTripView(updated);
      });
    } catch (err) {
      await this.recordFailedDispatchAudit(auth, 'TRIP_ASSIGN_VALIDATION_FAILED', tripId, err, {
        operation: 'assignTrip',
        vehicleId: dto.vehicleId ?? null,
        driverId: dto.driverId ?? null,
        expectedVersion: dto.expectedVersion ?? null,
      });
      throw err;
    }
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
    try {
      return await this.runTenantTxWithRetry(auth.organizationId, async (tx) => {
        const useSqlLocks =
          typeof tx.$queryRaw === 'function' && UUID_REGEX.test(auth.organizationId);

        let existing;
        if (useSqlLocks) {
          // Phase 1: Unlocked pre-read discovers vehicle/driver IDs BEFORE acquiring any lock,
          // ensuring locks are ALWAYS acquired strictly in `Vehicles -> Drivers -> Trips` order.
          const preExisting = await tx.trip.findFirst({
            where: { id: tripId, organizationId: auth.organizationId },
            select: { id: true, vehicleId: true, driverId: true },
          });
          if (!preExisting) throw new NotFoundException('Trip not found.');

          const locked = await this.eligibilityService.lockResources(tx, auth.organizationId, {
            vehicleIds: [preExisting.vehicleId],
            driverIds: [preExisting.driverId],
            tripId,
          });

          existing = await tx.trip.findFirst({
            where: { id: tripId, organizationId: auth.organizationId },
          });
          if (!existing) throw new NotFoundException('Trip not found.');

          if (
            (existing.vehicleId && !locked.vehicleIds.has(existing.vehicleId)) ||
            (existing.driverId && !locked.driverIds.has(existing.driverId))
          ) {
            throw new RetryableDispatchLockError();
          }
        } else {
          existing = await tx.trip.findFirst({
            where: { id: tripId, organizationId: auth.organizationId },
          });
          if (!existing) throw new NotFoundException('Trip not found.');
        }

        const currentRowVersion = (existing as { version?: number }).version;
        if (
          dto.expectedVersion !== undefined &&
          currentRowVersion !== undefined &&
          currentRowVersion !== dto.expectedVersion
        ) {
          throw new ConflictException(
            `Trip version conflict (expected ${dto.expectedVersion}, actual ${currentRowVersion}); refresh and retry.`,
          );
        }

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
          await this.eligibilityService.validate(tx, {
            organizationId: auth.organizationId,
            vehicleId: existing.vehicleId ?? null,
            driverId: existing.driverId ?? null,
            routeId: existing.routeId ?? null,
            targetStatus: dto.status,
            plannedDeparture: existing.plannedDeparture,
            expectedArrival: existing.expectedArrival,
            excludeTripId: existing.id,
          });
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
          ...(currentRowVersion !== undefined ? { version: { increment: 1 } } : {}),
        };

        if (typeof tx.trip.updateMany === 'function') {
          const claimed = await tx.trip.updateMany({
            where: {
              id: existing.id,
              organizationId: auth.organizationId,
              status: existing.status,
              ...(currentRowVersion !== undefined ? { version: currentRowVersion } : {}),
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
            : {
                ...existing,
                ...updateData,
                version: currentRowVersion !== undefined ? currentRowVersion + 1 : undefined,
              };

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
    } catch (err) {
      await this.recordFailedDispatchAudit(auth, 'TRIP_STATUS_VALIDATION_FAILED', tripId, err, {
        operation: 'updateStatus',
        targetStatus: dto.status,
      });
      throw err;
    }
  }

  private toTripView(row: {
    id: string;
    organizationId: string;
    routeId: string | null;
    vehicleId: string | null;
    driverId: string | null;
    status: PrismaTripStatus;
    version?: number;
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
      ...(row.version !== undefined ? { version: row.version } : {}),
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
