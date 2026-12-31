import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import {
  DocumentEntityType as PrismaDocumentEntityType,
  DocumentScanStatus as PrismaDocumentScanStatus,
  Prisma,
} from '@prisma/client';
import {
  AuthContext,
  DocumentEntityType,
  DocumentScanStatus,
  DocumentView,
  PermissionCode,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { isRestrictedDriverCaller, resolveLinkedDriverScope } from '../security/driver-scope';
import {
  ALLOWED_DOCUMENT_MIME_TYPES,
  MAX_DOCUMENT_BYTES,
  RegisterDocumentDto,
  UploadDocumentDto,
} from './dto/document.dto';
import { validateDocumentSignature } from './file-signature';
import { ObjectStorageService } from './object-storage.service';
import { VirusScannerService } from './virus-scanner.interface';

function mapDocumentView(row: {
  id: string;
  organizationId: string;
  entityType: PrismaDocumentEntityType;
  entityId: string;
  title: string;
  category: string;
  mimeType: string;
  sizeBytes: number;
  expiresAt: Date | null;
  scanStatus?: PrismaDocumentScanStatus | null;
  scanEngine?: string | null;
  scannedAt?: Date | null;
  quarantinedAt?: Date | null;
  sha256Hex?: string | null;
  createdAt: Date;
}): DocumentView {
  const scanStatus = (row.scanStatus ?? DocumentScanStatus.PENDING_SCAN) as DocumentScanStatus;
  return {
    id: row.id,
    organizationId: row.organizationId,
    entityType: row.entityType as unknown as DocumentEntityType,
    entityId: row.entityId,
    title: row.title,
    category: row.category,
    mimeType: row.mimeType,
    sizeBytes: row.sizeBytes,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    scanStatus,
    scanEngine: row.scanEngine ?? null,
    scannedAt: row.scannedAt?.toISOString() ?? null,
    quarantinedAt: row.quarantinedAt?.toISOString() ?? null,
    sha256Hex: row.sha256Hex ?? null,
    downloadAllowed: scanStatus === DocumentScanStatus.CLEAN,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class DocumentsService {
  private readonly logger = new Logger(DocumentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    @Optional() private readonly objectStorage?: ObjectStorageService,
    @Optional() private readonly virusScanner?: VirusScannerService,
  ) {}

  private async assertTenantEntityExists(
    tx: Prisma.TransactionClient,
    organizationId: string,
    entityType: DocumentEntityType,
    entityId: string,
  ): Promise<void> {
    switch (entityType) {
      case DocumentEntityType.ORGANIZATION:
        if (entityId !== organizationId) {
          throw new NotFoundException('Organization not found.');
        }
        return;
      case DocumentEntityType.VEHICLE: {
        const vehicle = await tx.vehicle.findFirst({
          where: { id: entityId, organizationId },
          select: { id: true },
        });
        if (!vehicle) throw new NotFoundException('Vehicle not found.');
        return;
      }
      case DocumentEntityType.DRIVER: {
        const driver = await tx.driver.findFirst({
          where: { id: entityId, organizationId },
          select: { id: true },
        });
        if (!driver) throw new NotFoundException('Driver not found.');
        return;
      }
      case DocumentEntityType.FUEL: {
        const fuel = await tx.fuelRecord.findFirst({
          where: { id: entityId, organizationId },
          select: { id: true },
        });
        if (!fuel) throw new NotFoundException('Fuel record not found.');
        return;
      }
      case DocumentEntityType.MAINTENANCE: {
        const maint = await tx.maintenanceRecord.findFirst({
          where: { id: entityId, organizationId },
          select: { id: true },
        });
        if (!maint) throw new NotFoundException('Maintenance record not found.');
        return;
      }
      default:
        throw new BadRequestException(`Unsupported document entityType: ${String(entityType)}`);
    }
  }

  async list(
    auth: AuthContext,
    entityType?: DocumentEntityType,
    entityId?: string,
  ): Promise<DocumentView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      let driverScopeFilter: Prisma.DocumentWhereInput = {};
      if (
        isRestrictedDriverCaller(auth) &&
        !auth.permissions.includes(PermissionCode.DOCUMENTS_WRITE)
      ) {
        const scope = await resolveLinkedDriverScope(tx, auth);
        if (!scope.driverId) return [];
        driverScopeFilter = {
          OR: [
            { entityType: PrismaDocumentEntityType.DRIVER, entityId: scope.driverId },
            ...(scope.assignedVehicleIds.length > 0
              ? [{ entityType: PrismaDocumentEntityType.VEHICLE, entityId: { in: scope.assignedVehicleIds } }]
              : []),
          ],
        };
      }

      const rows = await tx.document.findMany({
        where: {
          organizationId: auth.organizationId,
          ...driverScopeFilter,
          ...(entityType
            ? { entityType: entityType as unknown as PrismaDocumentEntityType }
            : {}),
          ...(entityId ? { entityId } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 200,
      });

      return rows.map((row) => mapDocumentView(row));
    });
  }

  private parseOptionalExpiry(expiresAt?: string): Date | null {
    if (!expiresAt) return null;
    const parsed = new Date(expiresAt);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`Invalid expiresAt date: ${expiresAt}`);
    }
    return parsed;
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
    const parsedExpiresAt = this.parseOptionalExpiry(dto.expiresAt);

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      await this.assertTenantEntityExists(tx, auth.organizationId, dto.entityType, dto.entityId);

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
          expiresAt: parsedExpiresAt,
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

      return mapDocumentView(created);
    });
  }

  /**
   * Uploads binary content to private tenant-scoped S3/MinIO storage after magic-byte validation
   * and fail-closed antivirus scanning.
   */
  async upload(auth: AuthContext, dto: UploadDocumentDto): Promise<DocumentView> {
    if (!this.objectStorage || !this.objectStorage.isConfigured()) {
      throw new ServiceUnavailableException('Object storage (S3/MinIO) is not configured.');
    }

    const parsedExpiresAt = this.parseOptionalExpiry(dto.expiresAt);
    const cleanedBase64 = dto.contentBase64.replace(/\s+/g, '');
    const buffer = Buffer.from(cleanedBase64, 'base64');
    const validated = validateDocumentSignature(buffer, dto.mimeType);

    // Pre-check tenant entity existence before storing any object bytes.
    await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
      this.assertTenantEntityExists(tx, auth.organizationId, dto.entityType, dto.entityId),
    );

    const storageKey = `org/${auth.organizationId}/documents/${randomUUID()}`;
    const stored = await this.objectStorage.putObject(
      auth.organizationId,
      storageKey,
      buffer,
      validated.detectedMimeType,
    );

    try {
      const scanResult = this.virusScanner
        ? await this.virusScanner.scan(buffer, dto.title)
        : {
            status: DocumentScanStatus.QUARANTINED,
            engine: 'none-fail-closed',
            detail: 'Virus scanner service not attached; file quarantined (fail-closed).',
          };
      const isQuarantined = scanResult.status !== DocumentScanStatus.CLEAN;
      const now = new Date();

      return await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
        const created = await tx.document.create({
          data: {
            organizationId: auth.organizationId,
            entityType: dto.entityType as unknown as PrismaDocumentEntityType,
            entityId: dto.entityId,
            title: dto.title.trim(),
            category: dto.category.trim().toUpperCase(),
            storageBucket: stored.bucket,
            storageKey: stored.storageKey,
            sha256Hex: stored.sha256Hex,
            mimeType: validated.detectedMimeType,
            sizeBytes: stored.sizeBytes,
            scanStatus: scanResult.status as unknown as PrismaDocumentScanStatus,
            scanEngine: scanResult.engine,
            scanDetail: scanResult.detail.slice(0, 500),
            scannedAt: now,
            quarantinedAt: isQuarantined ? now : null,
            expiresAt: parsedExpiresAt,
            uploadedById: auth.userId,
          },
        });

        await this.auditService.record(
          {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: isQuarantined ? 'DOCUMENT_QUARANTINED' : 'DOCUMENT_UPLOADED_CLEAN',
            resourceType: 'Document',
            resourceId: created.id,
            metadata: {
              entityType: dto.entityType,
              mimeType: validated.detectedMimeType,
              sizeBytes: stored.sizeBytes,
              scanStatus: scanResult.status,
              scanEngine: scanResult.engine,
            },
          },
          tx,
        );

        return mapDocumentView(created);
      });
    } catch (err) {
      // Compensating cleanup prevents orphaned objects when scanning or DB persistence fails after PUT.
      await this.objectStorage.deleteObject(auth.organizationId, stored.storageKey).catch((cleanupErr) => {
        this.logger.warn(
          `Failed to clean up orphaned object after upload rollback for org=${auth.organizationId}: ${String(
            cleanupErr instanceof Error ? cleanupErr.message : 'unknown error',
          )}`,
        );
      });
      throw err;
    }
  }

  /**
   * Issues a short-lived pre-signed download URL strictly for tenant-owned CLEAN scanned documents.
   * Fails closed on PENDING_SCAN, INFECTED, SCAN_FAILED, and QUARANTINED records.
   */
  async getDownloadUrl(
    auth: AuthContext,
    documentId: string,
    expiresInSeconds = 300,
  ): Promise<{ url: string; expiresAt: string; mimeType: string; title: string }> {
    if (!this.objectStorage || !this.objectStorage.isConfigured()) {
      throw new ServiceUnavailableException('Object storage (S3/MinIO) is not configured.');
    }

    const doc = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const found = await tx.document.findFirst({
        where: { id: documentId, organizationId: auth.organizationId },
      });
      if (!found) return null;

      if (
        isRestrictedDriverCaller(auth) &&
        !auth.permissions.includes(PermissionCode.DOCUMENTS_WRITE)
      ) {
        const scope = await resolveLinkedDriverScope(tx, auth);
        const ownsDriverDoc =
          found.entityType === PrismaDocumentEntityType.DRIVER &&
          scope.driverId !== null &&
          found.entityId === scope.driverId;
        const ownsAssignedVehicleDoc =
          found.entityType === PrismaDocumentEntityType.VEHICLE &&
          scope.assignedVehicleIds.includes(found.entityId);
        if (!ownsDriverDoc && !ownsAssignedVehicleDoc) {
          throw new ForbiddenException(
            'Drivers can only download their own profile documents or documents for actively assigned vehicles.',
          );
        }
      }
      return found;
    });
    if (!doc) {
      throw new NotFoundException('Document not found.');
    }

    const scanStatus = (doc.scanStatus ?? DocumentScanStatus.PENDING_SCAN) as DocumentScanStatus;
    if (scanStatus !== DocumentScanStatus.CLEAN) {
      throw new ForbiddenException(
        `Document download blocked: scan status is ${scanStatus} (fail-closed policy).`,
      );
    }

    if (doc.storageBucket) {
      const head = await this.objectStorage.headObject(auth.organizationId, doc.storageKey);
      if (!head.exists) {
        throw new NotFoundException('Stored document object was not found.');
      }
    }

    const signed = this.objectStorage.createPresignedGetUrl(
      auth.organizationId,
      doc.storageKey,
      expiresInSeconds,
      new Date(),
      doc.title,
    );

    await this.auditService.record({
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'DOCUMENT_DOWNLOAD_URL_ISSUED',
      resourceType: 'Document',
      resourceId: doc.id,
    });

    return {
      url: signed.url,
      expiresAt: signed.expiresAt,
      mimeType: doc.mimeType,
      title: doc.title,
    };
  }

  async remove(auth: AuthContext, documentId: string): Promise<{ deleted: boolean }> {
    const existing = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
      tx.document.findFirst({
        where: { id: documentId, organizationId: auth.organizationId },
      }),
    );
    if (!existing) throw new NotFoundException('Document not found.');

    // Delete backing object BEFORE removing DB row so storage outages never leave silent orphaned objects.
    if (existing.storageBucket) {
      if (!this.objectStorage || !this.objectStorage.isConfigured()) {
        throw new ServiceUnavailableException(
          'Object storage (S3/MinIO) is not configured; cannot delete stored document safely.',
        );
      }
      await this.objectStorage.deleteObject(auth.organizationId, existing.storageKey);
    }

    await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const deleted = await tx.document.deleteMany({
        where: { id: existing.id, organizationId: auth.organizationId },
      });
      if (deleted.count === 0) throw new NotFoundException('Document not found.');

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
    });

    return { deleted: true };
  }
}
