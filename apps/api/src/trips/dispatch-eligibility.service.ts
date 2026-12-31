import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  TripStatus as PrismaTripStatus,
  VehicleStatus as PrismaVehicleStatus,
} from '@prisma/client';
import { TripStatus } from '@fleetos/shared-types';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const INELIGIBLE_DRIVER_AVAILABILITY = new Set([
  'OFF_DUTY',
  'UNAVAILABLE',
  'ON_LEAVE',
  'SUSPENDED',
]);
const ACTIVE_DISPATCH_STATUSES: PrismaTripStatus[] = [
  PrismaTripStatus.ASSIGNED,
  PrismaTripStatus.IN_PROGRESS,
  PrismaTripStatus.DELAYED,
];

export class RetryableDispatchLockError extends Error {
  constructor(message = 'Concurrent dispatch lock-set change detected; retrying in canonical order') {
    super(message);
    this.name = 'RetryableDispatchLockError';
  }
}

export function isRetryableConcurrencyError(error: unknown): boolean {
  if (error instanceof RetryableDispatchLockError) {
    return true;
  }
  if (!error || typeof error !== 'object') {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  const metaCode = (error as { meta?: { code?: unknown } }).meta?.code;
  if (
    code === '40P01' ||
    code === '40001' ||
    code === 'P2034' ||
    metaCode === '40P01' ||
    metaCode === '40001' ||
    metaCode === 'P2034'
  ) {
    return true;
  }
  const msg = (error as { message?: unknown }).message;
  return (
    typeof msg === 'string' &&
    /(?:40P01|40001|deadlock detected|could not serialize access)/i.test(msg)
  );
}

export interface DispatchEligibilityInput {
  organizationId: string;
  vehicleId: string | null;
  driverId: string | null;
  routeId?: string | null;
  targetStatus: TripStatus;
  plannedDeparture: Date;
  expectedArrival: Date;
  excludeTripId?: string;
  now?: Date;
}

export interface DispatchEligibilityReport {
  eligible: boolean;
  warnings: string[];
  vehicleStatus: string | null;
  driverEmploymentStatus: string | null;
}

export interface LockedResourceSets {
  vehicleIds: Set<string>;
  driverIds: Set<string>;
  tripIds: Set<string>;
}

@Injectable()
export class DispatchEligibilityService {
  /**
   * Acquires PostgreSQL row locks (`FOR UPDATE`) in strict non-reentrant canonical order:
   *   `Vehicles (sorted UUIDs ASC)` -> `Drivers (sorted UUIDs ASC)` -> `Trips (sorted UUIDs ASC)`.
   * Callers must compute all candidate resource IDs prior to locking so `trips` is NEVER locked
   * before `vehicles` or `drivers`, eliminating lock-order inversion deadlocks.
   */
  async lockResources(
    tx: Prisma.TransactionClient,
    organizationId: string,
    opts: {
      vehicleIds?: Array<string | null | undefined>;
      driverIds?: Array<string | null | undefined>;
      tripId?: string | null | undefined;
      tripIds?: Array<string | null | undefined>;
    },
  ): Promise<LockedResourceSets> {
    const vehIds = Array.from(
      new Set((opts.vehicleIds ?? []).filter((id): id is string => Boolean(id && UUID_REGEX.test(id)))),
    ).sort();
    const drvIds = Array.from(
      new Set((opts.driverIds ?? []).filter((id): id is string => Boolean(id && UUID_REGEX.test(id)))),
    ).sort();
    const tIds = Array.from(
      new Set(
        [opts.tripId, ...(opts.tripIds ?? [])].filter((id): id is string =>
          Boolean(id && UUID_REGEX.test(id)),
        ),
      ),
    ).sort();

    if (typeof tx.$queryRaw !== 'function' || !UUID_REGEX.test(organizationId)) {
      return {
        vehicleIds: new Set(vehIds),
        driverIds: new Set(drvIds),
        tripIds: new Set(tIds),
      };
    }

    for (const vehId of vehIds) {
      await tx.$queryRaw`
        SELECT "id" FROM "public"."vehicles"
        WHERE "organization_id" = ${organizationId}::uuid AND "id" = ${vehId}::uuid
        FOR UPDATE
      `;
    }

    for (const drvId of drvIds) {
      await tx.$queryRaw`
        SELECT "id" FROM "public"."drivers"
        WHERE "organization_id" = ${organizationId}::uuid AND "id" = ${drvId}::uuid
        FOR UPDATE
      `;
    }

    for (const tId of tIds) {
      await tx.$queryRaw`
        SELECT "id" FROM "public"."trips"
        WHERE "organization_id" = ${organizationId}::uuid AND "id" = ${tId}::uuid
        FOR UPDATE
      `;
    }

    return {
      vehicleIds: new Set(vehIds),
      driverIds: new Set(drvIds),
      tripIds: new Set(tIds),
    };
  }

  /**
   * Unified dispatch & assignment eligibility validator shared identically across
   * `createTrip`, `assignTrip`, and `updateStatus`.
   */
  async validate(
    tx: Prisma.TransactionClient,
    input: DispatchEligibilityInput,
  ): Promise<DispatchEligibilityReport> {
    const now = input.now ?? new Date();
    const warnings: string[] = [];

    const isOperational =
      input.targetStatus === TripStatus.ASSIGNED ||
      input.targetStatus === TripStatus.IN_PROGRESS ||
      input.targetStatus === TripStatus.DELAYED;
    const isActiveExecution =
      input.targetStatus === TripStatus.IN_PROGRESS ||
      input.targetStatus === TripStatus.DELAYED;

    if (isOperational) {
      if (!input.vehicleId) {
        throw new BadRequestException(
          `Trip cannot enter ${input.targetStatus} without an assigned vehicle.`,
        );
      }
      if (!input.driverId) {
        throw new BadRequestException(
          `Trip cannot enter ${input.targetStatus} without an assigned driver.`,
        );
      }
    }

    if (input.routeId && typeof tx.route?.findFirst === 'function') {
      const route = await tx.route.findFirst({
        where: { id: input.routeId, organizationId: input.organizationId },
        select: { id: true },
      });
      if (!route) {
        throw new NotFoundException('Route not found in organization.');
      }
    }

    let vehicleOrigin: string | null = null;
    let vehicleStatus: string | null = null;
    if (input.vehicleId && typeof tx.vehicle?.findFirst === 'function') {
      const vehicle = await tx.vehicle.findFirst({
        where: {
          id: input.vehicleId,
          organizationId: input.organizationId,
          archivedAt: null,
        },
        select: { id: true, status: true, dataOrigin: true },
      });
      if (!vehicle) {
        throw new NotFoundException('Vehicle not found in organization.');
      }
      vehicleStatus = vehicle.status ?? null;
      vehicleOrigin = (vehicle as { dataOrigin?: string | null }).dataOrigin ?? null;

      if (
        vehicle.status === PrismaVehicleStatus.ARCHIVED ||
        vehicle.status === PrismaVehicleStatus.MAINTENANCE ||
        vehicle.status === PrismaVehicleStatus.INACTIVE
      ) {
        throw new BadRequestException(
          `Vehicle cannot be dispatched while status is ${vehicle.status}.`,
        );
      }

      if (
        input.targetStatus !== TripStatus.COMPLETED &&
        input.targetStatus !== TripStatus.CANCELLED &&
        typeof tx.trip?.findFirst === 'function'
      ) {
        const overlappingVehicleTrip = await tx.trip.findFirst({
          where: {
            organizationId: input.organizationId,
            vehicleId: input.vehicleId,
            ...(input.excludeTripId ? { id: { not: input.excludeTripId } } : {}),
            status: { in: ACTIVE_DISPATCH_STATUSES },
            plannedDeparture: { lt: input.expectedArrival },
            expectedArrival: { gt: input.plannedDeparture },
          },
          select: { id: true, origin: true, destination: true },
        });
        if (overlappingVehicleTrip && overlappingVehicleTrip.id !== input.excludeTripId) {
          throw new ConflictException(
            'Vehicle already has an active or scheduled overlapping trip in this dispatch window.',
          );
        }
      }
    }

    let driverOrigin: string | null = null;
    let driverEmploymentStatus: string | null = null;
    if (input.driverId && typeof tx.driver?.findFirst === 'function') {
      const driver = await tx.driver.findFirst({
        where: {
          id: input.driverId,
          organizationId: input.organizationId,
          archivedAt: null,
        },
        select: {
          id: true,
          employmentStatus: true,
          availabilityStatus: true,
          licenceNumber: true,
          licenceExpiry: true,
          dataOrigin: true,
        },
      });
      if (!driver) {
        throw new NotFoundException('Driver not found in organization.');
      }
      driverEmploymentStatus = driver.employmentStatus ?? null;
      driverOrigin = (driver as { dataOrigin?: string | null }).dataOrigin ?? null;

      if (driver.employmentStatus && driver.employmentStatus.toUpperCase() !== 'ACTIVE') {
        throw new BadRequestException(
          `Cannot assign driver with employment status "${driver.employmentStatus}".`,
        );
      }

      if (
        driver.availabilityStatus &&
        INELIGIBLE_DRIVER_AVAILABILITY.has(driver.availabilityStatus.toUpperCase())
      ) {
        throw new BadRequestException(
          `Driver is currently unavailable for dispatch (${driver.availabilityStatus}).`,
        );
      }

      if (driver.licenceExpiry && driver.licenceExpiry <= now) {
        throw new BadRequestException(
          'Driver driving licence is expired and ineligible for dispatch.',
        );
      }

      if (driver.licenceNumber !== undefined) {
        const trimmedLicence = driver.licenceNumber?.trim() ?? '';
        if (driver.licenceNumber !== null && trimmedLicence.length < 3) {
          throw new BadRequestException('Driver driving licence number format is invalid.');
        }
        if (driver.licenceNumber === null) {
          if (isActiveExecution) {
            throw new BadRequestException(
              'Driver cannot begin an active trip without a verified driving licence number.',
            );
          }
          warnings.push('Driver driving licence number is pending onboarding verification.');
        }
      }

      if (
        input.targetStatus !== TripStatus.COMPLETED &&
        input.targetStatus !== TripStatus.CANCELLED &&
        typeof tx.trip?.findFirst === 'function'
      ) {
        const overlappingDriverTrip = await tx.trip.findFirst({
          where: {
            organizationId: input.organizationId,
            driverId: input.driverId,
            ...(input.excludeTripId ? { id: { not: input.excludeTripId } } : {}),
            status: { in: ACTIVE_DISPATCH_STATUSES },
            plannedDeparture: { lt: input.expectedArrival },
            expectedArrival: { gt: input.plannedDeparture },
          },
          select: { id: true, origin: true, destination: true },
        });
        if (overlappingDriverTrip && overlappingDriverTrip.id !== input.excludeTripId) {
          throw new ConflictException(
            'Driver already has an active or scheduled overlapping trip in this dispatch window.',
          );
        }
      }
    }

    if (vehicleOrigin && driverOrigin && vehicleOrigin !== driverOrigin) {
      throw new BadRequestException(
        'Cannot mix demonstration and production dispatch resources on the same trip.',
      );
    }

    if (
      input.vehicleId &&
      input.driverId &&
      typeof tx.vehicleAssignment?.findFirst === 'function'
    ) {
      const existingVehAssign = await tx.vehicleAssignment.findFirst({
        where: {
          organizationId: input.organizationId,
          vehicleId: input.vehicleId,
          isActive: true,
        },
        select: { driverId: true },
      });
      if (existingVehAssign?.driverId && existingVehAssign.driverId !== input.driverId) {
        throw new ConflictException(
          'Vehicle is actively paired with a different driver; unassign first or select the assigned driver.',
        );
      }

      const existingDrvAssign = await tx.vehicleAssignment.findFirst({
        where: {
          organizationId: input.organizationId,
          driverId: input.driverId,
          isActive: true,
        },
        select: { vehicleId: true },
      });
      if (existingDrvAssign?.vehicleId && existingDrvAssign.vehicleId !== input.vehicleId) {
        throw new ConflictException(
          'Driver is actively paired with another vehicle; unassign first or dispatch their paired vehicle.',
        );
      }
    }

    return {
      eligible: true,
      warnings,
      vehicleStatus,
      driverEmploymentStatus,
    };
  }
}
