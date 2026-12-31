import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { FuelDataSource as PrismaFuelDataSource } from '@prisma/client';
import {
  AuthContext,
  FuelDataSource,
  FuelRecordView,
  FuelSummaryView,
  PermissionCode,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { isRestrictedDriverCaller, resolveLinkedDriverScope } from '../security/driver-scope';
import { CreateFuelRecordDto } from './dto/fuel.dto';

export function computeFuelSummary(
  records: ReadonlyArray<{
    liters: number;
    costAmount: number;
    odometerKm: number;
    vehicleId: string;
    isEstimated: boolean;
  }>,
): FuelSummaryView {
  let totalLiters = 0;
  let totalCost = 0;
  let containsEstimatedData = false;
  const minMaxByVehicle = new Map<string, { min: number; max: number }>();

  for (const row of records) {
    totalLiters += row.liters;
    totalCost += row.costAmount;
    if (row.isEstimated) containsEstimatedData = true;

    const bounds = minMaxByVehicle.get(row.vehicleId);
    if (!bounds) {
      minMaxByVehicle.set(row.vehicleId, { min: row.odometerKm, max: row.odometerKm });
    } else {
      bounds.min = Math.min(bounds.min, row.odometerKm);
      bounds.max = Math.max(bounds.max, row.odometerKm);
    }
  }

  let totalDistanceKm = 0;
  for (const bounds of minMaxByVehicle.values()) {
    totalDistanceKm += Math.max(0, bounds.max - bounds.min);
  }

  const averageKmPerLiter =
    totalDistanceKm > 0 && totalLiters > 0 ? Number((totalDistanceKm / totalLiters).toFixed(2)) : null;
  const costPerKm =
    totalDistanceKm > 0 ? Number((totalCost / totalDistanceKm).toFixed(4)) : null;

  return {
    totalLiters: Number(totalLiters.toFixed(2)),
    totalCost: Number(totalCost.toFixed(2)),
    totalDistanceKm: Number(totalDistanceKm.toFixed(2)),
    averageKmPerLiter,
    costPerKm,
    recordCount: records.length,
    containsEstimatedData,
  };
}

@Injectable()
export class FuelService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(auth: AuthContext, vehicleId?: string): Promise<FuelRecordView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.fuelRecord.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(vehicleId ? { vehicleId } : {}),
        },
        orderBy: { recordedAt: 'desc' },
      });

      return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        vehicleId: row.vehicleId,
        driverId: row.driverId,
        recordedAt: row.recordedAt.toISOString(),
        liters: row.liters,
        costAmount: row.costAmount,
        currency: row.currency,
        odometerKm: row.odometerKm,
        stationName: row.stationName,
        dataSource: row.dataSource as unknown as FuelDataSource,
        isEstimated: row.isEstimated,
      }));
    });
  }

  async create(auth: AuthContext, dto: CreateFuelRecordDto): Promise<FuelRecordView> {
    const recordedAt = dto.recordedAt ? new Date(dto.recordedAt) : new Date();
    if (Number.isNaN(recordedAt.getTime())) {
      throw new BadRequestException('Invalid recordedAt timestamp.');
    }

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const vehicle = await tx.vehicle.findFirst({
        where: { id: dto.vehicleId, organizationId: auth.organizationId, archivedAt: null },
        select: { id: true },
      });
      if (!vehicle) throw new NotFoundException('Vehicle not found in organization.');

      let resolvedDriverId: string | null = dto.driverId ?? null;
      if (
        isRestrictedDriverCaller(auth) &&
        !auth.permissions.includes(PermissionCode.FUEL_READ)
      ) {
        const scope = await resolveLinkedDriverScope(tx, auth);
        if (!scope.driverId) {
          throw new ForbiddenException('Driver account is not linked to a driver profile.');
        }
        if (resolvedDriverId && resolvedDriverId !== scope.driverId) {
          throw new ForbiddenException('Drivers may only log fuel entries under their own driver profile.');
        }
        resolvedDriverId = scope.driverId;
      } else if (resolvedDriverId) {
        const driver = await tx.driver.findFirst({
          where: { id: resolvedDriverId, organizationId: auth.organizationId, archivedAt: null },
          select: { id: true },
        });
        if (!driver) throw new NotFoundException('Driver not found in organization.');
      }

      const dataSource = dto.dataSource ?? FuelDataSource.MANUAL_ENTRY;
      const created = await tx.fuelRecord.create({
        data: {
          organizationId: auth.organizationId,
          vehicleId: dto.vehicleId,
          driverId: resolvedDriverId,
          recordedAt,
          liters: dto.liters,
          costAmount: dto.costAmount,
          currency: dto.currency?.trim().toUpperCase() || 'USD',
          odometerKm: dto.odometerKm,
          stationName: dto.stationName?.trim() ?? null,
          dataSource: dataSource as unknown as PrismaFuelDataSource,
          isEstimated: dto.isEstimated ?? false,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'FUEL_RECORD_CREATED',
          resourceType: 'FuelRecord',
          resourceId: created.id,
          metadata: { dataSource, isEstimated: created.isEstimated },
        },
        tx,
      );

      return {
        id: created.id,
        organizationId: created.organizationId,
        vehicleId: created.vehicleId,
        driverId: created.driverId,
        recordedAt: created.recordedAt.toISOString(),
        liters: created.liters,
        costAmount: created.costAmount,
        currency: created.currency,
        odometerKm: created.odometerKm,
        stationName: created.stationName,
        dataSource: created.dataSource as unknown as FuelDataSource,
        isEstimated: created.isEstimated,
      };
    });
  }

  async getSummary(auth: AuthContext, vehicleId?: string): Promise<FuelSummaryView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const records = await tx.fuelRecord.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(vehicleId ? { vehicleId } : {}),
        },
        select: {
          vehicleId: true,
          liters: true,
          costAmount: true,
          odometerKm: true,
          isEstimated: true,
        },
      });
      return computeFuelSummary(records);
    });
  }
}
