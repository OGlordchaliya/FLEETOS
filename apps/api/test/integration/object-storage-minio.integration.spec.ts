import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AuthContext, DocumentEntityType, DocumentScanStatus, PermissionCode, Role } from '@fleetos/shared-types';
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { DocumentsService } from '../../src/documents/documents.service';
import { MAX_DOCUMENT_BYTES } from '../../src/documents/dto/document.dto';
import { assertTenantStorageKey, ObjectStorageService } from '../../src/documents/object-storage.service';
import { VirusScannerService } from '../../src/documents/virus-scanner.interface';
import { PrismaService } from '../../src/prisma/prisma.service';

const RUN_STORAGE_INTEGRATION = process.env.RUN_STORAGE_INTEGRATION_TESTS === 'true';
const describeStorage = RUN_STORAGE_INTEGRATION ? describe : describe.skip;

describeStorage('M-03 Live MinIO / S3-Compatible Object Storage Integration Suite', () => {
  const orgA = randomUUID();
  const orgB = randomUUID();
  const vehA = randomUUID();

  const authA: AuthContext = {
    userId: randomUUID(),
    sessionId: randomUUID(),
    organizationId: orgA,
    email: 'owner-a@fleetos.test',
    role: Role.ORG_OWNER,
    permissions: [PermissionCode.DOCUMENTS_READ, PermissionCode.DOCUMENTS_WRITE],
    isPlatformSuperAdmin: false,
  };
  const authB: AuthContext = {
    userId: randomUUID(),
    sessionId: randomUUID(),
    organizationId: orgB,
    email: 'owner-b@fleetos.test',
    role: Role.ORG_OWNER,
    permissions: [PermissionCode.DOCUMENTS_READ, PermissionCode.DOCUMENTS_WRITE],
    isPlatformSuperAdmin: false,
  };

  let storage: ObjectStorageService;
  const rows = new Map<string, Record<string, unknown>>();
  const createdKeys: Array<{ orgId: string; key: string }> = [];

  function makeFakeTenantPrisma(simulateCreateFailure = false): PrismaService {
    return {
      runInTenantTransaction: async (orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          vehicle: {
            findFirst: async ({ where }: { where: { id: string; organizationId: string } }) =>
              where.id === vehA && where.organizationId === orgA ? { id: vehA } : null,
          },
          document: {
            create: async ({ data }: { data: Record<string, unknown> }) => {
              if (simulateCreateFailure) {
                throw new Error('Simulated DB persistence failure');
              }
              const id = randomUUID();
              const row = { id, ...data, createdAt: new Date() };
              rows.set(id, row);
              createdKeys.push({ orgId, key: String(data.storageKey) });
              return row;
            },
            findFirst: async ({ where }: { where: { id: string; organizationId: string } }) => {
              const found = rows.get(where.id);
              return found && found.organizationId === where.organizationId ? found : null;
            },
            deleteMany: async ({ where }: { where: { id: string; organizationId: string } }) => {
              const found = rows.get(where.id);
              if (found && found.organizationId === where.organizationId) {
                rows.delete(where.id);
                return { count: 1 };
              }
              return { count: 0 };
            },
          },
        }),
    } as unknown as PrismaService;
  }

  beforeAll(() => {
    storage = new ObjectStorageService();
    if (!storage.isConfigured()) {
      throw new Error('S3_ENDPOINT/S3_BUCKET/S3_ACCESS_KEY_ID/S3_SECRET_ACCESS_KEY are required for live MinIO tests.');
    }
  });

  afterAll(async () => {
    for (const item of createdKeys) {
      await storage.deleteObject(item.orgId, item.key).catch(() => undefined);
    }
  });

  it('verifies bucket readiness, full upload -> presigned retrieval -> delete, missing object, unauthorized/cross-tenant denial, invalid/oversized payloads, outage, and orphan rollback on real MinIO', async () => {
    // 1. Live bucket health probe
    const health = await storage.checkHealth();
    expect(health).toMatchObject({ configured: true, healthy: true, status: 'connected' });

    const scanner = new VirusScannerService();
    scanner.setAdapter({
      engineName: 'ci-clean-stub',
      scanBuffer: async () => ({ status: DocumentScanStatus.CLEAN, engine: 'ci-clean-stub', detail: 'OK' }),
    });
    const service = new DocumentsService(
      makeFakeTenantPrisma(false),
      { record: async () => undefined } as unknown as AuditService,
      storage,
      scanner,
    );

    // 2. Successful upload + exact byte SHA-256 verification
    const pdfBytes = Buffer.from(`%PDF-1.7\nFleetOS live MinIO test ${Date.now()}\n%%EOF`);
    const expectedSha = createHash('sha256').update(pdfBytes).digest('hex');
    const uploaded = await service.upload(authA, {
      entityType: DocumentEntityType.VEHICLE,
      entityId: vehA,
      title: 'Live Policy 2026.pdf',
      category: 'INSURANCE',
      mimeType: 'application/pdf',
      contentBase64: pdfBytes.toString('base64'),
    });
    expect(uploaded.sha256Hex).toBe(expectedSha);
    expect(uploaded.downloadAllowed).toBe(true);

    const row = rows.get(uploaded.id)!;
    const storageKey = String(row.storageKey);
    const headBefore = await storage.headObject(orgA, storageKey);
    expect(headBefore.exists).toBe(true);
    expect(headBefore.sizeBytes).toBe(pdfBytes.length);

    // 3. Direct unsigned GET to private MinIO bucket MUST be denied (403)
    const unsignedUrl = `${process.env.S3_ENDPOINT!.replace(/\/+$/, '')}/${process.env.S3_BUCKET}/${storageKey}`;
    const unsignedRes = await fetch(unsignedUrl);
    expect(unsignedRes.status).toBe(403);

    // 4. Authorized presigned GET succeeds with exact bytes & attachment disposition
    const dl = await service.getDownloadUrl(authA, uploaded.id, 120);
    const signedRes = await fetch(dl.url);
    expect(signedRes.status).toBe(200);
    expect(signedRes.headers.get('content-disposition')).toContain('attachment');
    const downloadedBytes = Buffer.from(await signedRes.arrayBuffer());
    expect(downloadedBytes.equals(pdfBytes)).toBe(true);

    // 5. Cross-tenant access denial (Tenant B cannot fetch or delete Tenant A's object)
    await expect(service.getDownloadUrl(authB, uploaded.id)).rejects.toThrow(NotFoundException);
    await expect(service.remove(authB, uploaded.id)).rejects.toThrow(NotFoundException);
    expect(() => assertTenantStorageKey(orgB, storageKey)).toThrow(BadRequestException);

    // 6. Invalid executable file type & oversized payload rejected without storing objects
    const exeBase64 = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]).toString('base64');
    await expect(
      service.upload(authA, {
        entityType: DocumentEntityType.VEHICLE,
        entityId: vehA,
        title: 'Fake PDF EXE',
        category: 'OTHER',
        mimeType: 'application/pdf',
        contentBase64: exeBase64,
      }),
    ).rejects.toThrow(BadRequestException);

    const oversized = Buffer.alloc(MAX_DOCUMENT_BYTES + 1, 0x20);
    oversized.write('%PDF-', 0);
    await expect(
      service.upload(authA, {
        entityType: DocumentEntityType.VEHICLE,
        entityId: vehA,
        title: 'Too Large',
        category: 'OTHER',
        mimeType: 'application/pdf',
        contentBase64: oversized.toString('base64'),
      }),
    ).rejects.toThrow(BadRequestException);

    // 7. Fail-closed quarantine blocks download (403)
    const qScanner = new VirusScannerService(); // default AV_SCANNER=none -> QUARANTINED
    const qService = new DocumentsService(
      makeFakeTenantPrisma(false),
      { record: async () => undefined } as unknown as AuditService,
      storage,
      qScanner,
    );
    const quarantined = await qService.upload(authA, {
      entityType: DocumentEntityType.VEHICLE,
      entityId: vehA,
      title: 'Unscanned Doc',
      category: 'PERMIT',
      mimeType: 'application/pdf',
      contentBase64: pdfBytes.toString('base64'),
    });
    expect(quarantined.scanStatus).toBe(DocumentScanStatus.QUARANTINED);
    await expect(qService.getDownloadUrl(authA, quarantined.id)).rejects.toThrow(ForbiddenException);
    await qService.remove(authA, quarantined.id);

    // 8. Missing backing object -> 404 on getDownloadUrl
    await storage.deleteObject(orgA, storageKey);
    expect((await storage.headObject(orgA, storageKey)).exists).toBe(false);
    await expect(service.getDownloadUrl(authA, uploaded.id)).rejects.toThrow(NotFoundException);

    // 9. Successful delete removes DB record idempotently even after object missing
    expect(await service.remove(authA, uploaded.id)).toEqual({ deleted: true });
    expect(rows.has(uploaded.id)).toBe(false);

    // 10. Compensating orphan cleanup: DB failure AFTER PUT removes object from MinIO
    const failingDbService = new DocumentsService(
      makeFakeTenantPrisma(true),
      { record: async () => undefined } as unknown as AuditService,
      storage,
      scanner,
    );
    const capturedKeys: string[] = [];
    const origPut = storage.putObject.bind(storage);
    storage.putObject = async (o, k, b, c) => {
      capturedKeys.push(k);
      return origPut(o, k, b, c);
    };
    try {
      await expect(
        failingDbService.upload(authA, {
          entityType: DocumentEntityType.VEHICLE,
          entityId: vehA,
          title: 'DB Fail Rollback',
          category: 'INSURANCE',
          mimeType: 'application/pdf',
          contentBase64: pdfBytes.toString('base64'),
        }),
      ).rejects.toThrow('Simulated DB persistence failure');
      expect(capturedKeys).toHaveLength(1);
      expect((await storage.headObject(orgA, capturedKeys[0]!)).exists).toBe(false);
    } finally {
      storage.putObject = origPut;
    }

    // 11. Storage outage reports disconnected & upload throws 503 with zero DB row
    const prevEndpoint = process.env.S3_ENDPOINT;
    process.env.S3_ENDPOINT = 'http://127.0.0.1:1';
    try {
      const outageHealth = await storage.checkHealth();
      expect(outageHealth).toMatchObject({ configured: true, healthy: false, status: 'disconnected' });
      const rowsBefore = rows.size;
      await expect(
        service.upload(authA, {
          entityType: DocumentEntityType.VEHICLE,
          entityId: vehA,
          title: 'Outage Doc',
          category: 'INSURANCE',
          mimeType: 'application/pdf',
          contentBase64: pdfBytes.toString('base64'),
        }),
      ).rejects.toThrow(ServiceUnavailableException);
      expect(rows.size).toBe(rowsBefore);
    } finally {
      process.env.S3_ENDPOINT = prevEndpoint;
    }
  });
});
