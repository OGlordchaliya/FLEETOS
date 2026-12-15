import { BadRequestException, NotFoundException } from '@nestjs/common';
import { AlertPriority, AlertType, AuthContext, DocumentEntityType, PermissionCode, Role } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { DocumentsService } from '../../src/documents/documents.service';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('Documents Validation & Alert Deduplication', () => {
  const auth: AuthContext = {
    userId: 'u-1',
    sessionId: 's-1',
    organizationId: '11111111-1111-1111-1111-111111111111',
    email: 'fm@acme.com',
    role: Role.FLEET_MANAGER,
    permissions: [PermissionCode.DOCUMENTS_WRITE, PermissionCode.ALERTS_MANAGE],
    isPlatformSuperAdmin: false,
  };

  it('rejects executable or disallowed MIME types and creates tenant-prefixed storage keys', async () => {
    const createMock = vi.fn().mockImplementation(async ({ data }) => ({
      ...data,
      id: 'doc-1',
      createdAt: new Date(),
    }));
    const prisma = {
      runInTenantTransaction: vi.fn((_orgId: string, fn: (t: unknown) => Promise<unknown>) =>
        fn({
          vehicle: { findFirst: vi.fn().mockResolvedValue({ id: '22222222-2222-2222-2222-222222222222' }) },
          document: { create: createMock },
        }),
      ),
    } as unknown as PrismaService;

    const documentsService = new DocumentsService(
      prisma,
      { record: vi.fn() } as unknown as AuditService,
    );

    await expect(
      documentsService.register(auth, {
        entityType: DocumentEntityType.VEHICLE,
        entityId: '22222222-2222-2222-2222-222222222222',
        title: 'Malicious payload',
        category: 'OTHER',
        mimeType: 'application/x-msdownload',
        sizeBytes: 1024,
      }),
    ).rejects.toThrow(BadRequestException);

    await documentsService.register(auth, {
      entityType: DocumentEntityType.VEHICLE,
      entityId: '22222222-2222-2222-2222-222222222222',
      title: 'Insurance Cert',
      category: 'INSURANCE',
      mimeType: 'application/pdf',
      sizeBytes: 2048,
    });

    const createdArg = createMock.mock.calls[0]?.[0]?.data as { storageKey: string };
    expect(createdArg.storageKey.startsWith(`org/${auth.organizationId}/docs/`)).toBe(true);
  });

  it('rejects missing or cross-tenant entityId references before creating document metadata', async () => {
    const createMock = vi.fn();
    const prisma = {
      runInTenantTransaction: vi.fn((_orgId: string, fn: (t: unknown) => Promise<unknown>) =>
        fn({
          vehicle: { findFirst: vi.fn().mockResolvedValue(null) },
          driver: { findFirst: vi.fn().mockResolvedValue(null) },
          fuelRecord: { findFirst: vi.fn().mockResolvedValue(null) },
          maintenanceRecord: { findFirst: vi.fn().mockResolvedValue(null) },
          document: { create: createMock },
        }),
      ),
    } as unknown as PrismaService;

    const documentsService = new DocumentsService(
      prisma,
      { record: vi.fn() } as unknown as AuditService,
    );

    const foreignId = '99999999-9999-4999-8999-999999999999';
    for (const entityType of [
      DocumentEntityType.VEHICLE,
      DocumentEntityType.DRIVER,
      DocumentEntityType.FUEL,
      DocumentEntityType.MAINTENANCE,
      DocumentEntityType.ORGANIZATION,
    ]) {
      await expect(
        documentsService.register(auth, {
          entityType,
          entityId: foreignId,
          title: 'Cross-tenant Ref',
          category: 'COMPLIANCE',
          mimeType: 'application/pdf',
          sizeBytes: 1024,
        }),
      ).rejects.toThrow(NotFoundException);
    }

    expect(createMock).not.toHaveBeenCalled();
  });

  it('deduplicates active alerts sharing the same dedupKey', async () => {
    const createMock = vi.fn();
    const prisma = {
      runInTenantTransaction: vi.fn((_orgId: string, fn: (t: unknown) => Promise<unknown>) =>
        fn({
          alert: {
            findFirst: vi.fn().mockResolvedValue({ id: 'existing-alert-1' }),
            create: createMock,
          },
        }),
      ),
    } as unknown as PrismaService;

    const alertsService = new AlertsService(
      prisma,
      { record: vi.fn() } as unknown as AuditService,
    );

    const res = await alertsService.createOrDeduplicate({
      organizationId: auth.organizationId,
      type: AlertType.DOCUMENT_EXPIRY,
      priority: AlertPriority.HIGH,
      dedupKey: 'doc-expiry:veh-1',
      description: 'Insurance expires in 7 days',
    });

    expect(res).toEqual({ id: 'existing-alert-1', deduplicated: true });
    expect(createMock).not.toHaveBeenCalled();
  });
});
