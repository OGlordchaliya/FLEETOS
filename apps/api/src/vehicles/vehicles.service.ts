import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  FuelType as PrismaFuelType,
  Prisma,
  TripStatus as PrismaTripStatus,
  VehicleStatus as PrismaVehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  classifyLocationStatus,
  DataOrigin,
  DeviceConnectionStatus,
  evaluateVehicleCompleteness,
  FuelType,
  PermissionCode,
  VehicleAssignmentHistoryView,
  VehicleStatus,
  VehicleView,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import {
  resolveVehicleLatestTimestamp,
  selectPrimaryVehicleGpsDevice,
  sortGpsDevicesByFreshness,
} from '../gps/gps-selection.helper';
import { computeDeviceConnectionStatus } from '../gps/telemetry-validator';
import { PrismaService } from '../prisma/prisma.service';
import { isRestrictedDriverCaller, resolveLinkedDriverScope } from '../security/driver-scope';
import { AssignDriverDto, CreateVehicleDto, UpdateVehicleDto } from './dto/vehicle.dto';

function parseOptionalDate(value?: string): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(`Invalid date value: ${value}`);
  }
  return parsed;
}

@Injectable()
export class VehiclesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlementService: EntitlementService,
    private readonly auditService: AuditService,
  ) {}

  private async resolveDriverAccessibleVehicleIds(
    tx: Prisma.TransactionClient,
    auth: AuthContext,
  ): Promise<string[]> {
    const scope = await resolveLinkedDriverScope(tx, auth);
    if (!scope.driverId) return [];
    const allowed = new Set(scope.assignedVehicleIds);
    if (typeof tx.trip?.findMany === 'function') {
      const driverTrips = await tx.trip.findMany({
        where: {
          organizationId: auth.organizationId,
          driverId: scope.driverId,
          status: {
            in: [
              PrismaTripStatus.ASSIGNED,
              PrismaTripStatus.IN_PROGRESS,
              PrismaTripStatus.DELAYED,
            ],
          },
        },
        select: { vehicleId: true },
      });
      for (const trip of driverTrips) {
        if (trip.vehicleId) {
          allowed.add(trip.vehicleId);
        }
      }
    }
    return Array.from(allowed);
  }

  async list(auth: AuthContext, statusFilter?: VehicleStatus): Promise<VehicleView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      let restrictedIds: string[] | null = null;
      if (
        isRestrictedDriverCaller(auth) &&
        !auth.permissions.includes(PermissionCode.VEHICLES_WRITE)
      ) {
        restrictedIds = await this.resolveDriverAccessibleVehicleIds(tx, auth);
        if (restrictedIds.length === 0) return [];
      }

      const rows = await tx.vehicle.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(restrictedIds !== null ? { id: { in: restrictedIds } } : {}),
          status: statusFilter
            ? (statusFilter as unknown as PrismaVehicleStatus)
            : { not: PrismaVehicleStatus.ARCHIVED },
        },
        orderBy: { createdAt: 'desc' },
        include: {
          assignments: {
            where: { isActive: true },
            take: 1,
            include: { driver: { select: { id: true, fullName: true } } },
          },
          gpsDevices: {
            select: { id: true, deviceIdentifier: true, lastTelemetryAt: true, updatedAt: true },
            orderBy: [
              { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
              { updatedAt: 'desc' },
              { id: 'desc' },
            ],
          },
          location: {
            select: { recordedAt: true },
          },
        },
      });

      return rows.map((row) => this.toView(row));
    });
  }

  async getById(auth: AuthContext, vehicleId: string): Promise<VehicleView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      if (
        isRestrictedDriverCaller(auth) &&
        !auth.permissions.includes(PermissionCode.VEHICLES_WRITE)
      ) {
        const accessible = await this.resolveDriverAccessibleVehicleIds(tx, auth);
        if (!accessible.includes(vehicleId)) {
          throw new NotFoundException('Vehicle not found.');
        }
      }

      const row = await tx.vehicle.findFirst({
        where: { id: vehicleId, organizationId: auth.organizationId },
        include: {
          assignments: {
            where: { isActive: true },
            take: 1,
            include: { driver: { select: { id: true, fullName: true } } },
          },
          gpsDevices: {
            select: { id: true, deviceIdentifier: true, lastTelemetryAt: true, updatedAt: true },
            orderBy: [
              { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
              { updatedAt: 'desc' },
              { id: 'desc' },
            ],
          },
          location: {
            select: { recordedAt: true },
          },
        },
      });
      if (!row) {
        throw new NotFoundException('Vehicle not found.');
      }
      return this.toView(row);
    });
  }

  async listAssignments(
    auth: AuthContext,
    vehicleId: string,
  ): Promise<VehicleAssignmentHistoryView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      if (
        isRestrictedDriverCaller(auth) &&
        !auth.permissions.includes(PermissionCode.VEHICLES_WRITE)
      ) {
        const accessible = await this.resolveDriverAccessibleVehicleIds(tx, auth);
        if (!accessible.includes(vehicleId)) {
          throw new NotFoundException('Vehicle not found.');
        }
      }

      const vehicle = await tx.vehicle.findFirst({
        where: { id: vehicleId, organizationId: auth.organizationId },
        select: { id: true },
      });
      if (!vehicle) throw new NotFoundException('Vehicle not found.');

      const rows = await tx.vehicleAssignment.findMany({
        where: { organizationId: auth.organizationId, vehicleId },
        orderBy: { assignedAt: 'desc' },
        take: 100,
        include: { driver: { select: { fullName: true, employeeId: true } } },
      });

      return rows.map((r) => ({
        id: r.id,
        vehicleId: r.vehicleId,
        driverId: r.driverId,
        driverName: r.driver.fullName,
        driverEmployeeId: r.driver.employeeId,
        assignedAt: r.assignedAt.toISOString(),
        unassignedAt: r.unassignedAt?.toISOString() ?? null,
        isActive: r.isActive,
      }));
    });
  }

  async create(auth: AuthContext, dto: CreateVehicleDto): Promise<VehicleView> {
    const normalizedReg = dto.registrationNumber.trim().toUpperCase();
    if (dto.status === VehicleStatus.ARCHIVED) {
      throw new BadRequestException('Cannot register a new vehicle directly in ARCHIVED status.');
    }

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      await this.entitlementService.assertVehicleQuota(auth.organizationId, tx);

      const existing = await tx.vehicle.findUnique({
        where: {
          organizationId_registrationNumber: {
            organizationId: auth.organizationId,
            registrationNumber: normalizedReg,
          },
        },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException(`Vehicle registration ${normalizedReg} already exists.`);
      }

      const created = await tx.vehicle.create({
        data: {
          organizationId: auth.organizationId,
          registrationNumber: normalizedReg,
          name: dto.name.trim(),
          vehicleType: dto.vehicleType?.trim() || 'UNSPECIFIED',
          manufacturer: dto.manufacturer?.trim() || null,
          model: dto.model?.trim() || null,
          year: dto.year ?? null,
          fuelType: (dto.fuelType ?? FuelType.DIESEL) as unknown as PrismaFuelType,
          ...(dto.status !== undefined
            ? { status: dto.status as unknown as PrismaVehicleStatus }
            : {}),
          odometerKm: dto.odometerKm ?? 0,
          notes: dto.notes?.trim() ?? null,
          insurancePolicyNo: dto.insurancePolicyNo?.trim() ?? null,
          insuranceExpiry: parseOptionalDate(dto.insuranceExpiry) ?? null,
          registrationExpiry: parseOptionalDate(dto.registrationExpiry) ?? null,
          fitnessExpiry: parseOptionalDate(dto.fitnessExpiry) ?? null,
          permitExpiry: parseOptionalDate(dto.permitExpiry) ?? null,
          pollutionExpiry: parseOptionalDate(dto.pollutionExpiry) ?? null,
        },
        include: {
          assignments: {
            where: { isActive: true },
            take: 1,
            include: { driver: { select: { id: true, fullName: true } } },
          },
          gpsDevices: {
            select: { id: true, deviceIdentifier: true, lastTelemetryAt: true, updatedAt: true },
            orderBy: [
              { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
              { updatedAt: 'desc' },
              { id: 'desc' },
            ],
          },
          location: { select: { recordedAt: true } },
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'VEHICLE_CREATED',
          resourceType: 'Vehicle',
          resourceId: created.id,
          metadata: { registrationNumber: normalizedReg },
        },
        tx,
      );

      return this.toView(created);
    });
  }

  async update(auth: AuthContext, vehicleId: string, dto: UpdateVehicleDto): Promise<VehicleView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.vehicle.findFirst({
        where: { id: vehicleId, organizationId: auth.organizationId },
      });
      if (!existing) {
        throw new NotFoundException('Vehicle not found.');
      }
      if (existing.status === PrismaVehicleStatus.ARCHIVED) {
        throw new BadRequestException('Archived vehicles cannot be modified.');
      }

      if (dto.odometerKm !== undefined && dto.odometerKm < existing.odometerKm) {
        throw new BadRequestException('Odometer reading cannot decrease below current recorded mileage.');
      }

      const archivingNow = dto.status === VehicleStatus.ARCHIVED;

      const updated = await tx.vehicle.update({
        where: { id: existing.id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.vehicleType !== undefined ? { vehicleType: dto.vehicleType.trim() || 'UNSPECIFIED' } : {}),
          ...(dto.manufacturer !== undefined
            ? { manufacturer: dto.manufacturer === null ? null : dto.manufacturer.trim() || null }
            : {}),
          ...(dto.model !== undefined
            ? { model: dto.model === null ? null : dto.model.trim() || null }
            : {}),
          ...(dto.year !== undefined ? { year: dto.year } : {}),
          ...(dto.fuelType !== undefined
            ? { fuelType: dto.fuelType as unknown as PrismaFuelType }
            : {}),
          ...(dto.status !== undefined
            ? { status: dto.status as unknown as PrismaVehicleStatus }
            : {}),
          ...(archivingNow ? { archivedAt: new Date() } : {}),
          ...(dto.odometerKm !== undefined ? { odometerKm: dto.odometerKm } : {}),
          ...(dto.notes !== undefined
            ? { notes: dto.notes === null ? null : dto.notes.trim() || null }
            : {}),
          ...(dto.insurancePolicyNo !== undefined
            ? { insurancePolicyNo: dto.insurancePolicyNo.trim() }
            : {}),
          ...(dto.insuranceExpiry !== undefined
            ? { insuranceExpiry: parseOptionalDate(dto.insuranceExpiry) ?? null }
            : {}),
          ...(dto.registrationExpiry !== undefined
            ? { registrationExpiry: parseOptionalDate(dto.registrationExpiry) ?? null }
            : {}),
          ...(dto.fitnessExpiry !== undefined
            ? { fitnessExpiry: parseOptionalDate(dto.fitnessExpiry) ?? null }
            : {}),
          ...(dto.permitExpiry !== undefined
            ? { permitExpiry: parseOptionalDate(dto.permitExpiry) ?? null }
            : {}),
          ...(dto.pollutionExpiry !== undefined
            ? { pollutionExpiry: parseOptionalDate(dto.pollutionExpiry) ?? null }
            : {}),
        },
        include: {
          assignments: {
            where: { isActive: true },
            take: 1,
            include: { driver: { select: { id: true, fullName: true } } },
          },
          gpsDevices: {
            select: { id: true, deviceIdentifier: true, lastTelemetryAt: true, updatedAt: true },
            orderBy: [
              { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
              { updatedAt: 'desc' },
              { id: 'desc' },
            ],
          },
          location: { select: { recordedAt: true } },
        },
      });

      if (archivingNow) {
        await tx.vehicleAssignment.updateMany({
          where: { organizationId: auth.organizationId, vehicleId: existing.id, isActive: true },
          data: { isActive: false, unassignedAt: new Date() },
        });
      }

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'VEHICLE_UPDATED',
          resourceType: 'Vehicle',
          resourceId: existing.id,
        },
        tx,
      );

      return this.toView(updated);
    });
  }

  async archive(auth: AuthContext, vehicleId: string): Promise<{ archived: boolean }> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.vehicle.findFirst({
        where: { id: vehicleId, organizationId: auth.organizationId },
      });
      if (!existing) {
        throw new NotFoundException('Vehicle not found.');
      }

      await tx.vehicle.update({
        where: { id: existing.id },
        data: {
          status: PrismaVehicleStatus.ARCHIVED,
          archivedAt: new Date(),
        },
      });

      await tx.vehicleAssignment.updateMany({
        where: { organizationId: auth.organizationId, vehicleId: existing.id, isActive: true },
        data: { isActive: false, unassignedAt: new Date() },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'VEHICLE_ARCHIVED',
          resourceType: 'Vehicle',
          resourceId: existing.id,
        },
        tx,
      );

      return { archived: true };
    });
  }

  async assignDriver(
    auth: AuthContext,
    vehicleId: string,
    dto: AssignDriverDto,
  ): Promise<{ assigned: boolean; vehicleId: string; driverId: string }> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const [vehicle, driver] = await Promise.all([
        tx.vehicle.findFirst({
          where: {
            id: vehicleId,
            organizationId: auth.organizationId,
            status: { not: PrismaVehicleStatus.ARCHIVED },
          },
        }),
        tx.driver.findFirst({
          where: {
            id: dto.driverId,
            organizationId: auth.organizationId,
            archivedAt: null,
          },
        }),
      ]);

      if (!vehicle) throw new NotFoundException('Vehicle not found.');
      if (!driver) throw new NotFoundException('Driver not found.');
      if (driver.employmentStatus && driver.employmentStatus.toUpperCase() !== 'ACTIVE') {
        throw new BadRequestException(
          `Cannot assign driver with employment status "${driver.employmentStatus}".`,
        );
      }

      if (typeof tx.vehicleAssignment.findFirst === 'function') {
        const conflictingDriverAssignment = await tx.vehicleAssignment.findFirst({
          where: {
            organizationId: auth.organizationId,
            driverId: driver.id,
            vehicleId: { not: vehicle.id },
            isActive: true,
          },
          select: { vehicleId: true },
        });
        if (conflictingDriverAssignment) {
          throw new ConflictException(
            'Driver is already actively assigned to another vehicle. Unassign first before reassigning.',
          );
        }
      }

      const now = new Date();
      await tx.vehicleAssignment.updateMany({
        where: {
          organizationId: auth.organizationId,
          vehicleId: vehicle.id,
          isActive: true,
        },
        data: { isActive: false, unassignedAt: now },
      });

      try {
        await tx.vehicleAssignment.create({
          data: {
            organizationId: auth.organizationId,
            vehicleId: vehicle.id,
            driverId: driver.id,
            isActive: true,
          },
        });
      } catch (err) {
        if ((err as { code?: string } | null)?.code === 'P2002') {
          throw new ConflictException(
            'Concurrent driver/vehicle assignment conflict detected. Retry after checking active assignments.',
          );
        }
        throw err;
      }

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'VEHICLE_DRIVER_ASSIGNED',
          resourceType: 'Vehicle',
          resourceId: vehicle.id,
          metadata: { driverId: driver.id },
        },
        tx,
      );

      return { assigned: true, vehicleId: vehicle.id, driverId: driver.id };
    });
  }

  async unassignDriver(
    auth: AuthContext,
    vehicleId: string,
  ): Promise<{ unassigned: boolean; vehicleId: string }> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const vehicle = await tx.vehicle.findFirst({
        where: { id: vehicleId, organizationId: auth.organizationId, archivedAt: null },
        select: { id: true },
      });
      if (!vehicle) throw new NotFoundException('Vehicle not found.');

      const result = await tx.vehicleAssignment.updateMany({
        where: {
          organizationId: auth.organizationId,
          vehicleId: vehicle.id,
          isActive: true,
        },
        data: { isActive: false, unassignedAt: new Date() },
      });

      if (result.count > 0) {
        await this.auditService.record(
          {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'VEHICLE_DRIVER_UNASSIGNED',
            resourceType: 'Vehicle',
            resourceId: vehicle.id,
          },
          tx,
        );
      }

      return { unassigned: result.count > 0, vehicleId: vehicle.id };
    });
  }

  private toView(row: {
    id: string;
    organizationId: string;
    registrationNumber: string;
    name: string;
    vehicleType: string;
    manufacturer: string | null;
    model: string | null;
    year: number | null;
    fuelType: PrismaFuelType;
    odometerKm: number;
    status: PrismaVehicleStatus;
    notes?: string | null;
    dataOrigin?: string;
    insuranceExpiry: Date | null;
    registrationExpiry: Date | null;
    fitnessExpiry: Date | null;
    permitExpiry: Date | null;
    pollutionExpiry: Date | null;
    createdAt: Date;
    updatedAt: Date;
    assignments?: Array<{ driver: { id: string; fullName: string } }>;
    gpsDevices?: Array<{
      id: string;
      deviceIdentifier: string;
      lastTelemetryAt: Date | null;
      updatedAt?: Date | null;
    }>;
    location?: { recordedAt: Date } | null;
  }): VehicleView {
    const assignments = Array.isArray(row.assignments) ? row.assignments : [];
    const gpsDevices = Array.isArray(row.gpsDevices)
      ? sortGpsDevicesByFreshness(row.gpsDevices)
      : [];
    const activeAssignment = assignments[0];
    const primaryDevice = selectPrimaryVehicleGpsDevice(gpsDevices);
    const latestTimestamp = resolveVehicleLatestTimestamp(row.location?.recordedAt, gpsDevices);
    const hasConfiguredGps = gpsDevices.length > 0;
    const gpsStatus = primaryDevice
      ? computeDeviceConnectionStatus(latestTimestamp)
      : DeviceConnectionStatus.UNCONFIGURED;
    const locationClassification = classifyLocationStatus(latestTimestamp, hasConfiguredGps);

    return {
      id: row.id,
      organizationId: row.organizationId,
      registrationNumber: row.registrationNumber,
      name: row.name,
      vehicleType: row.vehicleType,
      manufacturer: row.manufacturer ?? null,
      model: row.model ?? null,
      year: row.year ?? null,
      fuelType: row.fuelType as unknown as FuelType,
      odometerKm: row.odometerKm,
      status: row.status as unknown as VehicleStatus,
      notes: row.notes ?? null,
      dataOrigin: (row.dataOrigin as DataOrigin | undefined) ?? DataOrigin.PRODUCTION,
      insuranceExpiry: row.insuranceExpiry?.toISOString() ?? null,
      registrationExpiry: row.registrationExpiry?.toISOString() ?? null,
      fitnessExpiry: row.fitnessExpiry?.toISOString() ?? null,
      permitExpiry: row.permitExpiry?.toISOString() ?? null,
      pollutionExpiry: row.pollutionExpiry?.toISOString() ?? null,
      assignedDriverId: activeAssignment?.driver.id ?? null,
      assignedDriverName: activeAssignment?.driver.fullName ?? null,
      gpsDeviceCount: gpsDevices.length,
      primaryDeviceId: primaryDevice?.id ?? null,
      primaryDeviceIdentifier: primaryDevice?.deviceIdentifier ?? null,
      gpsStatus,
      locationClassification,
      lastLocationAt: latestTimestamp?.toISOString() ?? null,
      completeness: evaluateVehicleCompleteness({
        vehicleType: row.vehicleType,
        manufacturer: row.manufacturer,
        model: row.model,
        year: row.year,
        assignedDriverId: activeAssignment?.driver.id ?? null,
        gpsDeviceCount: gpsDevices.length,
        hasTelemetry: Boolean(latestTimestamp),
        insuranceExpiry: row.insuranceExpiry,
        registrationExpiry: row.registrationExpiry,
        fitnessExpiry: row.fitnessExpiry,
        permitExpiry: row.permitExpiry,
        pollutionExpiry: row.pollutionExpiry,
      }),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
