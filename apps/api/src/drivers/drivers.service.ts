import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { MembershipStatus, Prisma } from '@prisma/client';
import {
  AuthContext,
  DataOrigin,
  DriverView,
  evaluateDriverCompleteness,
  PermissionCode,
  VehicleAssignmentHistoryView,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateDriverDto, UpdateDriverDto } from './dto/driver.dto';

function parseOptionalDriverDate(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException(`Invalid licenceExpiry date: ${value}`);
  }
  return parsed;
}

@Injectable()
export class DriversService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  private async validateLinkedUser(
    tx: Prisma.TransactionClient,
    organizationId: string,
    userId: string,
    excludeDriverId?: string,
  ): Promise<void> {
    if (typeof tx.organizationMembership?.findUnique === 'function') {
      const member = await tx.organizationMembership.findUnique({
        where: {
          organizationId_userId: {
            organizationId,
            userId,
          },
        },
        select: { status: true },
      });
      if (!member || member.status !== MembershipStatus.ACTIVE) {
        throw new BadRequestException('Linked user must be an active member of this organization.');
      }
    }

    if (typeof tx.driver?.findFirst === 'function') {
      const existingBinding = await tx.driver.findFirst({
        where: {
          organizationId,
          userId,
          archivedAt: null,
          ...(excludeDriverId ? { id: { not: excludeDriverId } } : {}),
        },
        select: { id: true },
      });
      if (existingBinding) {
        throw new ConflictException('That user account is already linked to another active driver profile.');
      }
    }
  }

  async list(auth: AuthContext): Promise<DriverView[]> {
    const canViewPii = auth.permissions.includes(PermissionCode.DRIVERS_PII_READ);
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.driver.findMany({
        where: { organizationId: auth.organizationId, archivedAt: null },
        include: {
          assignments: {
            where: { isActive: true },
            take: 1,
            include: { vehicle: { select: { id: true, registrationNumber: true } } },
          },
        },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((row) => this.toView(row, canViewPii));
    });
  }

  async getById(auth: AuthContext, driverId: string): Promise<DriverView> {
    const canViewPii = auth.permissions.includes(PermissionCode.DRIVERS_PII_READ);
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const row = await tx.driver.findFirst({
        where: { id: driverId, organizationId: auth.organizationId, archivedAt: null },
        include: {
          assignments: {
            where: { isActive: true },
            take: 1,
            include: { vehicle: { select: { id: true, registrationNumber: true } } },
          },
        },
      });
      if (!row) {
        throw new NotFoundException('Driver not found.');
      }
      return this.toView(row, canViewPii);
    });
  }

  async listAssignments(
    auth: AuthContext,
    driverId: string,
  ): Promise<Array<VehicleAssignmentHistoryView & { vehicleRegistration?: string }>> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const driver = await tx.driver.findFirst({
        where: { id: driverId, organizationId: auth.organizationId },
        select: { id: true, fullName: true, employeeId: true },
      });
      if (!driver) throw new NotFoundException('Driver not found.');

      const rows = await tx.vehicleAssignment.findMany({
        where: { organizationId: auth.organizationId, driverId },
        orderBy: { assignedAt: 'desc' },
        take: 100,
        include: { vehicle: { select: { registrationNumber: true } } },
      });

      return rows.map((r) => ({
        id: r.id,
        vehicleId: r.vehicleId,
        vehicleRegistration: r.vehicle.registrationNumber,
        driverId: r.driverId,
        driverName: driver.fullName,
        driverEmployeeId: driver.employeeId,
        assignedAt: r.assignedAt.toISOString(),
        unassignedAt: r.unassignedAt?.toISOString() ?? null,
        isActive: r.isActive,
      }));
    });
  }

  async create(auth: AuthContext, dto: CreateDriverDto): Promise<DriverView> {
    const normalizedEmpId = dto.employeeId.trim().toUpperCase();
    const canViewPii = auth.permissions.includes(PermissionCode.DRIVERS_PII_READ);
    const parsedExpiry = parseOptionalDriverDate(dto.licenceExpiry) ?? null;

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.driver.findUnique({
        where: {
          organizationId_employeeId: {
            organizationId: auth.organizationId,
            employeeId: normalizedEmpId,
          },
        },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException(`Driver employeeId ${normalizedEmpId} already exists.`);
      }

      if (dto.userId) {
        await this.validateLinkedUser(tx, auth.organizationId, dto.userId);
      }

      const created = await tx.driver.create({
        data: {
          organizationId: auth.organizationId,
          userId: dto.userId ?? null,
          employeeId: normalizedEmpId,
          fullName: dto.fullName.trim(),
          phone: dto.phone?.trim() ?? null,
          email: dto.email?.trim().toLowerCase() ?? null,
          licenceNumber: dto.licenceNumber ? dto.licenceNumber.trim() || null : null,
          licenceCategory: dto.licenceCategory?.trim() ?? null,
          licenceExpiry: parsedExpiry,
          emergencyContact: dto.emergencyContact?.trim() ?? null,
        },
        include: {
          assignments: {
            where: { isActive: true },
            take: 1,
            include: { vehicle: { select: { id: true, registrationNumber: true } } },
          },
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'DRIVER_CREATED',
          resourceType: 'Driver',
          resourceId: created.id,
          metadata: { employeeId: normalizedEmpId, userId: dto.userId ?? null },
        },
        tx,
      );

      return this.toView(created, canViewPii);
    });
  }

  async update(auth: AuthContext, driverId: string, dto: UpdateDriverDto): Promise<DriverView> {
    const canViewPii = auth.permissions.includes(PermissionCode.DRIVERS_PII_READ);
    const parsedExpiry =
      dto.licenceExpiry !== undefined ? parseOptionalDriverDate(dto.licenceExpiry) : undefined;

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.driver.findFirst({
        where: { id: driverId, organizationId: auth.organizationId, archivedAt: null },
      });
      if (!existing) {
        throw new NotFoundException('Driver not found.');
      }

      if (dto.userId) {
        await this.validateLinkedUser(tx, auth.organizationId, dto.userId, existing.id);
      }

      const normalizedEmployment = dto.employmentStatus?.trim().toUpperCase();
      const archivingNow = normalizedEmployment === 'ARCHIVED';

      const updated = await tx.driver.update({
        where: { id: existing.id },
        data: {
          ...(dto.userId !== undefined ? { userId: dto.userId } : {}),
          ...(dto.fullName !== undefined ? { fullName: dto.fullName.trim() } : {}),
          ...(dto.phone !== undefined ? { phone: dto.phone.trim() || null } : {}),
          ...(dto.email !== undefined ? { email: dto.email.trim().toLowerCase() || null } : {}),
          ...(dto.licenceNumber !== undefined
            ? { licenceNumber: dto.licenceNumber === null ? null : dto.licenceNumber.trim() || null }
            : {}),
          ...(dto.licenceCategory !== undefined ? { licenceCategory: dto.licenceCategory.trim() || null } : {}),
          ...(dto.emergencyContact !== undefined ? { emergencyContact: dto.emergencyContact.trim() || null } : {}),
          ...(parsedExpiry !== undefined ? { licenceExpiry: parsedExpiry } : {}),
          ...(normalizedEmployment !== undefined ? { employmentStatus: normalizedEmployment } : {}),
          ...(archivingNow ? { archivedAt: new Date() } : {}),
          ...(dto.availabilityStatus !== undefined
            ? { availabilityStatus: dto.availabilityStatus.trim().toUpperCase() }
            : {}),
        },
        include: {
          assignments: {
            where: { isActive: true },
            take: 1,
            include: { vehicle: { select: { id: true, registrationNumber: true } } },
          },
        },
      });

      if (archivingNow) {
        await tx.vehicleAssignment.updateMany({
          where: { organizationId: auth.organizationId, driverId: existing.id, isActive: true },
          data: { isActive: false, unassignedAt: new Date() },
        });
      }

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'DRIVER_UPDATED',
          resourceType: 'Driver',
          resourceId: existing.id,
        },
        tx,
      );

      return this.toView(updated, canViewPii);
    });
  }

  async archive(auth: AuthContext, driverId: string): Promise<{ archived: boolean }> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.driver.findFirst({
        where: { id: driverId, organizationId: auth.organizationId, archivedAt: null },
      });
      if (!existing) {
        throw new NotFoundException('Driver not found.');
      }

      await tx.driver.update({
        where: { id: existing.id },
        data: { archivedAt: new Date(), employmentStatus: 'ARCHIVED' },
      });

      await tx.vehicleAssignment.updateMany({
        where: { organizationId: auth.organizationId, driverId: existing.id, isActive: true },
        data: { isActive: false, unassignedAt: new Date() },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'DRIVER_ARCHIVED',
          resourceType: 'Driver',
          resourceId: existing.id,
          metadata: { employeeId: existing.employeeId },
        },
        tx,
      );

      return { archived: true };
    });
  }

  private toView(
    row: {
      id: string;
      organizationId: string;
      userId?: string | null;
      employeeId: string;
      fullName: string;
      phone: string | null;
      email: string | null;
      licenceNumber: string | null;
      licenceCategory: string | null;
      licenceExpiry: Date | null;
      employmentStatus: string;
      availabilityStatus: string;
      dataOrigin?: string;
      createdAt: Date;
      updatedAt: Date;
      assignments?: Array<{ vehicle: { id: string; registrationNumber: string } }>;
    },
    canViewPii: boolean,
  ): DriverView {
    const activeAssignment = Array.isArray(row.assignments) ? row.assignments[0] : undefined;
    const assignedVehicleId = activeAssignment?.vehicle.id ?? null;
    const assignedVehicleRegistration = activeAssignment?.vehicle.registrationNumber ?? null;
    const piiRedacted = !canViewPii;

    return {
      id: row.id,
      organizationId: row.organizationId,
      userId: row.userId ?? null,
      employeeId: row.employeeId,
      fullName: row.fullName,
      phone: canViewPii ? row.phone : null,
      email: canViewPii ? row.email : null,
      licenceNumber: canViewPii ? row.licenceNumber : null,
      licenceCategory: row.licenceCategory,
      licenceExpiry: row.licenceExpiry?.toISOString() ?? null,
      employmentStatus: row.employmentStatus,
      availabilityStatus: row.availabilityStatus,
      assignedVehicleId,
      assignedVehicleRegistration,
      dataOrigin: (row.dataOrigin as DataOrigin | undefined) ?? DataOrigin.PRODUCTION,
      completeness: evaluateDriverCompleteness({
        licenceNumber: canViewPii ? row.licenceNumber : null,
        licenceExpiry: row.licenceExpiry,
        phone: canViewPii ? row.phone : null,
        userId: row.userId ?? null,
        assignedVehicleId,
        piiRedacted,
      }),
      piiRedacted,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
