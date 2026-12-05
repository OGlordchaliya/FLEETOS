import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { AuthContext, DriverView, PermissionCode } from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateDriverDto, UpdateDriverDto } from './dto/driver.dto';

@Injectable()
export class DriversService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(auth: AuthContext): Promise<DriverView[]> {
    const canViewPii = auth.permissions.includes(PermissionCode.DRIVERS_PII_READ);
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.driver.findMany({
        where: { organizationId: auth.organizationId, archivedAt: null },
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
      });
      if (!row) {
        throw new NotFoundException('Driver not found.');
      }
      return this.toView(row, canViewPii);
    });
  }

  async create(auth: AuthContext, dto: CreateDriverDto): Promise<DriverView> {
    const normalizedEmpId = dto.employeeId.trim().toUpperCase();
    const canViewPii = auth.permissions.includes(PermissionCode.DRIVERS_PII_READ);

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

      const created = await tx.driver.create({
        data: {
          organizationId: auth.organizationId,
          employeeId: normalizedEmpId,
          fullName: dto.fullName.trim(),
          phone: dto.phone?.trim() ?? null,
          email: dto.email?.trim().toLowerCase() ?? null,
          licenceNumber: dto.licenceNumber.trim(),
          licenceCategory: dto.licenceCategory?.trim() ?? null,
          licenceExpiry: dto.licenceExpiry ? new Date(dto.licenceExpiry) : null,
          emergencyContact: dto.emergencyContact?.trim() ?? null,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'DRIVER_CREATED',
          resourceType: 'Driver',
          resourceId: created.id,
          metadata: { employeeId: normalizedEmpId },
        },
        tx,
      );

      return this.toView(created, canViewPii);
    });
  }

  async update(auth: AuthContext, driverId: string, dto: UpdateDriverDto): Promise<DriverView> {
    const canViewPii = auth.permissions.includes(PermissionCode.DRIVERS_PII_READ);
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.driver.findFirst({
        where: { id: driverId, organizationId: auth.organizationId, archivedAt: null },
      });
      if (!existing) {
        throw new NotFoundException('Driver not found.');
      }

      const updated = await tx.driver.update({
        where: { id: existing.id },
        data: {
          ...(dto.fullName !== undefined ? { fullName: dto.fullName.trim() } : {}),
          ...(dto.phone !== undefined ? { phone: dto.phone.trim() } : {}),
          ...(dto.email !== undefined ? { email: dto.email.trim().toLowerCase() } : {}),
          ...(dto.licenceExpiry !== undefined
            ? { licenceExpiry: new Date(dto.licenceExpiry) }
            : {}),
          ...(dto.employmentStatus !== undefined
            ? { employmentStatus: dto.employmentStatus.trim() }
            : {}),
          ...(dto.availabilityStatus !== undefined
            ? { availabilityStatus: dto.availabilityStatus.trim() }
            : {}),
        },
      });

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

      return { archived: true };
    });
  }

  private toView(
    row: {
      id: string;
      organizationId: string;
      employeeId: string;
      fullName: string;
      phone: string | null;
      email: string | null;
      licenceNumber: string;
      licenceCategory: string | null;
      licenceExpiry: Date | null;
      employmentStatus: string;
      availabilityStatus: string;
      createdAt: Date;
      updatedAt: Date;
    },
    canViewPii: boolean,
  ): DriverView {
    return {
      id: row.id,
      organizationId: row.organizationId,
      employeeId: row.employeeId,
      fullName: row.fullName,
      phone: canViewPii ? row.phone : null,
      email: canViewPii ? row.email : null,
      licenceNumber: canViewPii ? row.licenceNumber : null,
      licenceCategory: row.licenceCategory,
      licenceExpiry: row.licenceExpiry?.toISOString() ?? null,
      employmentStatus: row.employmentStatus,
      availabilityStatus: row.availabilityStatus,
      piiRedacted: !canViewPii,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
