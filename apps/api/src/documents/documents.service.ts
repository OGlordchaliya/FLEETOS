import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DocumentEntityType as PrismaDocumentEntityType } from '@prisma/client';
import { AuthContext, DocumentEntityType, DocumentView } from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  ALLOWED_DOCUMENT_MIME_TYPES,
  MAX_DOCUMENT_BYTES,
  RegisterDocumentDto,
} from './dto/document.dto';

@Injectable()
export class DocumentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async list(
    auth: AuthContext,
    entityType?: DocumentEntityType,
    entityId?: string,
  ): Promise<DocumentView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.document.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(entityType
            ? { entityType: entityType as unknown as PrismaDocumentEntityType }
            : {}),
          ...(entityId ? { entityId } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });

      return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        entityType: row.entityType as unknown as DocumentEntityType,
        entityId: row.entityId,
        title: row.title,
        category: row.category,
        mimeType: row.mimeType,
        sizeBytes: row.sizeBytes,
        expiresAt: row.expiresAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      }));
    });
  }

  async register(auth: AuthContext, dto: RegisterDocumentDto): Promise<DocumentView> {
    if (
      !ALLOWED_DOCUMENT_MIME_TYPES.includes(
        dto.mimeType as (typeof ALLOWED_DOCUMENT_MIME_TYPES)[number],
      )
    ) {
      throw new BadRequestException(
        `Unsupported document MIME type. Allowed: ${ALLOWED_DOCUMENT_MIME_TYPES.join(', ')}`,
      );
    }

    if (dto.sizeBytes > MAX_DOCUMENT_BYTES) {
      throw new BadRequestException(`Document exceeds maximum size of ${MAX_DOCUMENT_BYTES} bytes.`);
    }

    const storageKey = `org/${auth.organizationId}/docs/${randomUUID()}`;

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      switch (dto.entityType) {
        case DocumentEntityType.ORGANIZATION:
          if (dto.entityId !== auth.organizationId) {
            throw new NotFoundException('Organization not found.');
          }
          break;
        case DocumentEntityType.VEHICLE: {
          const vehicle = await tx.vehicle.findFirst({
            where: { id: dto.entityId, organizationId: auth.organizationId },
            select: { id: true },
          });
          if (!vehicle) throw new NotFoundException('Vehicle not found.');
          break;
        }
        case DocumentEntityType.DRIVER: {
          const driver = await tx.driver.findFirst({
            where: { id: dto.entityId, organizationId: auth.organizationId },
            select: { id: true },
          });
          if (!driver) throw new NotFoundException('Driver not found.');
          break;
        }
        case DocumentEntityType.FUEL: {
          const fuel = await tx.fuelRecord.findFirst({
            where: { id: dto.entityId, organizationId: auth.organizationId },
            select: { id: true },
          });
          if (!fuel) throw new NotFoundException('Fuel record not found.');
          break;
        }
        case DocumentEntityType.MAINTENANCE: {
          const maint = await tx.maintenanceRecord.findFirst({
            where: { id: dto.entityId, organizationId: auth.organizationId },
            select: { id: true },
          });
          if (!maint) throw new NotFoundException('Maintenance record not found.');
          break;
        }
        default:
          throw new BadRequestException(`Unsupported document entityType: ${String(dto.entityType)}`);
      }

      const created = await tx.document.create({
        data: {
          organizationId: auth.organizationId,
          entityType: dto.entityType as unknown as PrismaDocumentEntityType,
          entityId: dto.entityId,
          title: dto.title.trim(),
          category: dto.category.trim().toUpperCase(),
          storageKey,
          mimeType: dto.mimeType,
          sizeBytes: dto.sizeBytes,
          expiresAt: dto.expiresAt ? new Date(dto.expiresAt) : null,
          uploadedById: auth.userId,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'DOCUMENT_REGISTERED',
          resourceType: 'Document',
          resourceId: created.id,
          metadata: { entityType: dto.entityType, mimeType: dto.mimeType },
        },
        tx,
      );

      return {
        id: created.id,
        organizationId: created.organizationId,
        entityType: created.entityType as unknown as DocumentEntityType,
        entityId: created.entityId,
        title: created.title,
        category: created.category,
        mimeType: created.mimeType,
        sizeBytes: created.sizeBytes,
        expiresAt: created.expiresAt?.toISOString() ?? null,
        createdAt: created.createdAt.toISOString(),
      };
    });
  }

  async remove(auth: AuthContext, documentId: string): Promise<{ deleted: boolean }> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.document.findFirst({
        where: { id: documentId, organizationId: auth.organizationId },
      });
      if (!existing) throw new NotFoundException('Document not found.');

      await tx.document.delete({ where: { id: existing.id } });
      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'DOCUMENT_DELETED',
          resourceType: 'Document',
          resourceId: existing.id,
        },
        tx,
      );

      return { deleted: true };
    });
  }
}
