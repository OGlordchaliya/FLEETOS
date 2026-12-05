import { Injectable, NotFoundException } from '@nestjs/common';
import {
  MaintenanceStatus as PrismaMaintenanceStatus,
  MaintenanceType as PrismaMaintenanceType,
} from '@prisma/client';
import {
  AuthContext,
  MaintenanceRecordView,
  MaintenanceStatus,
  MaintenanceType,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateMaintenanceRecordDto,
  CreateMaintenanceScheduleDto,
} from './dto/maintenance.dto';

export interface MaintenanceScheduleView {
  id: string;
  vehicleId: string;
  title: string;
  intervalKm: number | null;
  intervalDays: number | null;
  nextDueOdometerKm: number | null;
  nextDueDate: string | null;
  isDueNow: boolean;
}

@Injectable()
export class MaintenanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listSchedules(auth: AuthContext, vehicleId?: string): Promise<MaintenanceScheduleView[]> {
    const now = new Date();
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.maintenanceSchedule.findMany({
        where: {
          organizationId: auth.organizationId,
          isActive: true,
          ...(vehicleId ? { vehicleId } : {}),
        },
        include: { vehicle: { select: { odometerKm: true } } },
        orderBy: { nextDueDate: 'asc' },
      });

      return rows.map((row) => {
        const dueByDate = row.nextDueDate !== null && row.nextDueDate <= now;
        const dueByOdometer =
          row.nextDueOdometerKm !== null && row.vehicle.odometerKm >= row.nextDueOdometerKm;

        return {
          id: row.id,
          vehicleId: row.vehicleId,
          title: row.title,
          intervalKm: row.intervalKm,
          intervalDays: row.intervalDays,
          nextDueOdometerKm: row.nextDueOdometerKm,
          nextDueDate: row.nextDueDate?.toISOString() ?? null,
          isDueNow: dueByDate || dueByOdometer,
        };
      });
    });
  }

  async createSchedule(
    auth: AuthContext,
    dto: CreateMaintenanceScheduleDto,
  ): Promise<MaintenanceScheduleView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const vehicle = await tx.vehicle.findFirst({
        where: { id: dto.vehicleId, organizationId: auth.organizationId, archivedAt: null },
        select: { id: true, odometerKm: true },
      });
      if (!vehicle) throw new NotFoundException('Vehicle not found in organization.');

      const nextDueOdometerKm =
        dto.nextDueOdometerKm ??
        (dto.intervalKm !== undefined ? vehicle.odometerKm + dto.intervalKm : null);
      const nextDueDate = dto.nextDueDate
        ? new Date(dto.nextDueDate)
        : dto.intervalDays !== undefined
          ? new Date(Date.now() + dto.intervalDays * 86400 * 1000)
          : null;

      const created = await tx.maintenanceSchedule.create({
        data: {
          organizationId: auth.organizationId,
          vehicleId: dto.vehicleId,
          title: dto.title.trim(),
          intervalKm: dto.intervalKm ?? null,
          intervalDays: dto.intervalDays ?? null,
          lastServiceOdometerKm: vehicle.odometerKm,
          lastServiceDate: new Date(),
          nextDueOdometerKm,
          nextDueDate,
        },
      });

      return {
        id: created.id,
        vehicleId: created.vehicleId,
        title: created.title,
        intervalKm: created.intervalKm,
        intervalDays: created.intervalDays,
        nextDueOdometerKm: created.nextDueOdometerKm,
        nextDueDate: created.nextDueDate?.toISOString() ?? null,
        isDueNow: false,
      };
    });
  }

  async listRecords(auth: AuthContext, vehicleId?: string): Promise<MaintenanceRecordView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.maintenanceRecord.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(vehicleId ? { vehicleId } : {}),
        },
        orderBy: { servicedAt: 'desc' },
      });

      return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        vehicleId: row.vehicleId,
        scheduleId: row.scheduleId,
        type: row.type as unknown as MaintenanceType,
        status: row.status as unknown as MaintenanceStatus,
        description: row.description,
        serviceProvider: row.serviceProvider,
        partsCost: row.partsCost,
        laborCost: row.laborCost,
        totalCost: row.totalCost,
        downtimeHours: row.downtimeHours,
        servicedAt: row.servicedAt.toISOString(),
      }));
    });
  }

  async createRecord(
    auth: AuthContext,
    dto: CreateMaintenanceRecordDto,
  ): Promise<MaintenanceRecordView> {
    const totalCost = Number((dto.partsCost + dto.laborCost).toFixed(2));
    const servicedAt = dto.servicedAt ? new Date(dto.servicedAt) : new Date();
    const status = dto.status ?? MaintenanceStatus.COMPLETED;

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const vehicle = await tx.vehicle.findFirst({
        where: { id: dto.vehicleId, organizationId: auth.organizationId, archivedAt: null },
        select: { id: true, odometerKm: true },
      });
      if (!vehicle) throw new NotFoundException('Vehicle not found in organization.');

      if (dto.scheduleId) {
        const schedule = await tx.maintenanceSchedule.findFirst({
          where: { id: dto.scheduleId, organizationId: auth.organizationId },
        });
        if (!schedule) throw new NotFoundException('Maintenance schedule not found.');

        if (status === MaintenanceStatus.COMPLETED) {
          await tx.maintenanceSchedule.update({
            where: { id: schedule.id },
            data: {
              lastServiceOdometerKm: vehicle.odometerKm,
              lastServiceDate: servicedAt,
              nextDueOdometerKm: schedule.intervalKm
                ? vehicle.odometerKm + schedule.intervalKm
                : schedule.nextDueOdometerKm,
              nextDueDate: schedule.intervalDays
                ? new Date(servicedAt.getTime() + schedule.intervalDays * 86400 * 1000)
                : schedule.nextDueDate,
            },
          });
        }
      }

      const created = await tx.maintenanceRecord.create({
        data: {
          organizationId: auth.organizationId,
          vehicleId: dto.vehicleId,
          scheduleId: dto.scheduleId ?? null,
          type: dto.type as unknown as PrismaMaintenanceType,
          status: status as unknown as PrismaMaintenanceStatus,
          description: dto.description.trim(),
          serviceProvider: dto.serviceProvider?.trim() ?? null,
          partsCost: dto.partsCost,
          laborCost: dto.laborCost,
          totalCost,
          downtimeHours: dto.downtimeHours ?? 0,
          servicedAt,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'MAINTENANCE_RECORD_CREATED',
          resourceType: 'MaintenanceRecord',
          resourceId: created.id,
          metadata: { totalCost },
        },
        tx,
      );

      return {
        id: created.id,
        organizationId: created.organizationId,
        vehicleId: created.vehicleId,
        scheduleId: created.scheduleId,
        type: created.type as unknown as MaintenanceType,
        status: created.status as unknown as MaintenanceStatus,
        description: created.description,
        serviceProvider: created.serviceProvider,
        partsCost: created.partsCost,
        laborCost: created.laborCost,
        totalCost: created.totalCost,
        downtimeHours: created.downtimeHours,
        servicedAt: created.servicedAt.toISOString(),
      };
    });
  }
}
