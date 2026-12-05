import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { FuelType as PrismaFuelType, VehicleStatus as PrismaVehicleStatus } from '@prisma/client';
import {
  AuthContext,
  FuelType,
  VehicleStatus,
  VehicleView,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { PrismaService } from '../prisma/prisma.service';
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

  async list(auth: AuthContext, statusFilter?: VehicleStatus): Promise<VehicleView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.vehicle.findMany({
        where: {
          organizationId: auth.organizationId,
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
        },
      });

      return rows.map((row) => this.toView(row));
    });
  }

  async getById(auth: AuthContext, vehicleId: string): Promise<VehicleView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const row = await tx.vehicle.findFirst({
        where: { id: vehicleId, organizationId: auth.organizationId },
        include: {
          assignments: {
            where: { isActive: true },
            take: 1,
            include: { driver: { select: { id: true, fullName: true } } },
          },
        },
      });
      if (!row) {
        throw new NotFoundException('Vehicle not found.');
      }
      return this.toView(row);
    });
  }

  async create(auth: AuthContext, dto: CreateVehicleDto): Promise<VehicleView> {
    const normalizedReg = dto.registrationNumber.trim().toUpperCase();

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
          vehicleType: dto.vehicleType.trim(),
          manufacturer: dto.manufacturer.trim(),
          model: dto.model.trim(),
          year: dto.year,
          fuelType: (dto.fuelType ?? FuelType.DIESEL) as unknown as PrismaFuelType,
          odometerKm: dto.odometerKm ?? 0,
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

      if (dto.odometerKm !== undefined && dto.odometerKm < existing.odometerKm) {
        throw new BadRequestException('Odometer reading cannot decrease below current recorded mileage.');
      }

      const updated = await tx.vehicle.update({
        where: { id: existing.id },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.status !== undefined
            ? { status: dto.status as unknown as PrismaVehicleStatus }
            : {}),
          ...(dto.odometerKm !== undefined ? { odometerKm: dto.odometerKm } : {}),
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
        },
      });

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

      await tx.vehicleAssignment.updateMany({
        where: {
          organizationId: auth.organizationId,
          vehicleId: vehicle.id,
          isActive: true,
        },
        data: { isActive: false, unassignedAt: new Date() },
      });

      await tx.vehicleAssignment.create({
        data: {
          organizationId: auth.organizationId,
          vehicleId: vehicle.id,
          driverId: driver.id,
          isActive: true,
        },
      });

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

  private toView(row: {
    id: string;
    organizationId: string;
    registrationNumber: string;
    name: string;
    vehicleType: string;
    manufacturer: string;
    model: string;
    year: number;
    fuelType: PrismaFuelType;
    odometerKm: number;
    status: PrismaVehicleStatus;
    insuranceExpiry: Date | null;
    registrationExpiry: Date | null;
    fitnessExpiry: Date | null;
    permitExpiry: Date | null;
    pollutionExpiry: Date | null;
    createdAt: Date;
    updatedAt: Date;
    assignments: Array<{ driver: { id: string; fullName: string } }>;
  }): VehicleView {
    const activeAssignment = row.assignments[0];
    return {
      id: row.id,
      organizationId: row.organizationId,
      registrationNumber: row.registrationNumber,
      name: row.name,
      vehicleType: row.vehicleType,
      manufacturer: row.manufacturer,
      model: row.model,
      year: row.year,
      fuelType: row.fuelType as unknown as FuelType,
      odometerKm: row.odometerKm,
      status: row.status as unknown as VehicleStatus,
      insuranceExpiry: row.insuranceExpiry?.toISOString() ?? null,
      registrationExpiry: row.registrationExpiry?.toISOString() ?? null,
      fitnessExpiry: row.fitnessExpiry?.toISOString() ?? null,
      permitExpiry: row.permitExpiry?.toISOString() ?? null,
      pollutionExpiry: row.pollutionExpiry?.toISOString() ?? null,
      assignedDriverId: activeAssignment?.driver.id ?? null,
      assignedDriverName: activeAssignment?.driver.fullName ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
