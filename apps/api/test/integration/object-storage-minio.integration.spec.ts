import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { PlanTier, PrismaClient, RoleCode } from '@prisma/client';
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

  it('F-01: persists Document metadata in real PostgreSQL (fleetos_app RLS) paired with live MinIO object upload, presigned GET & delete', async () => {
    const adminUrl = process.env.FLEETOS_ADMIN_DATABASE_URL?.trim();
    const appUrl = process.env.APP_DATABASE_URL?.trim();
    if (!adminUrl || !appUrl) {
      throw new Error('FLEETOS_ADMIN_DATABASE_URL and APP_DATABASE_URL are required for F-01 DB+MinIO test.');
    }

    const adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });
    const appPrisma = new PrismaService({ datasources: { db: { url: appUrl } } });
    const pgOrgA = 'c1111111-1111-4111-8111-111111111111';
    const pgOrgB = 'c2222222-2222-4222-8222-222222222222';
    const pgUserA = 'ca111111-1111-4111-8111-111111111111';
    const pgUserB = 'cb222222-2222-4222-8222-222222222222';
    const pgVehA = 'c3333333-3333-4333-8333-333333333333';

    await adminPrisma.$connect();
    await appPrisma.$connect();
    try {
      await adminPrisma.organization.deleteMany({ where: { id: { in: [pgOrgA, pgOrgB] } } });
      await adminPrisma.user.deleteMany({ where: { id: { in: [pgUserA, pgUserB] } } });
      const ownerRole = await adminPrisma.role.findUniqueOrThrow({ where: { code: RoleCode.ORG_OWNER } });
      await adminPrisma.organization.createMany({
        data: [
          { id: pgOrgA, name: 'Phase F Org A', slug: 'phase-f-org-a', status: 'ACTIVE' },
          { id: pgOrgB, name: 'Phase F Org B', slug: 'phase-f-org-b', status: 'ACTIVE' },
        ],
      });
      await adminPrisma.subscription.createMany({
        data: [
          { organizationId: pgOrgA, planTier: PlanTier.FREE_TRIAL, status: 'ACTIVE', maxVehicles: 5, maxUsers: 5, maxGpsDevices: 5 },
          { organizationId: pgOrgB, planTier: PlanTier.FREE_TRIAL, status: 'ACTIVE', maxVehicles: 5, maxUsers: 5, maxGpsDevices: 5 },
        ],
      });
      await adminPrisma.user.createMany({
        data: [
          { id: pgUserA, email: 'owner-a@phase-f.test', passwordHash: 'argon2-test', fullName: 'Owner A', status: 'ACTIVE' },
          { id: pgUserB, email: 'owner-b@phase-f.test', passwordHash: 'argon2-test', fullName: 'Owner B', status: 'ACTIVE' },
        ],
      });
      await adminPrisma.organizationMembership.createMany({
        data: [
          { organizationId: pgOrgA, userId: pgUserA, roleId: ownerRole.id, status: 'ACTIVE' },
          { organizationId: pgOrgB, userId: pgUserB, roleId: ownerRole.id, status: 'ACTIVE' },
        ],
      });
      await adminPrisma.vehicle.create({
        data: {
          id: pgVehA,
          organizationId: pgOrgA,
          registrationNumber: 'DL-01-F001',
          name: 'Doc Vehicle',
          vehicleType: 'Truck',
          manufacturer: 'Tata',
          model: 'Ultra',
          year: 2025,
        },
      });

      const scanner = new VirusScannerService();
      scanner.setAdapter({
        engineName: 'ci-clean-stub',
        scanBuffer: async () => ({ status: DocumentScanStatus.CLEAN, engine: 'ci-clean-stub', detail: 'OK' }),
      });
      const realService = new DocumentsService(appPrisma, new AuditService(appPrisma), storage, scanner);
      const pgAuthA: AuthContext = { ...authA, userId: pgUserA, organizationId: pgOrgA };
      const pgAuthB: AuthContext = { ...authB, userId: pgUserB, organizationId: pgOrgB };
      const bytes = Buffer.from(`%PDF-1.7\nPhase F real DB+MinIO ${Date.now()}\n%%EOF`);

      const doc = await realService.upload(pgAuthA, {
        entityType: DocumentEntityType.VEHICLE,
        entityId: pgVehA,
        title: 'RC Certificate.pdf',
        category: 'REGISTRATION',
        mimeType: 'application/pdf',
        contentBase64: bytes.toString('base64'),
      });
      expect(doc.sha256Hex).toBe(createHash('sha256').update(bytes).digest('hex'));

      // Tenant B RLS blocks listing, download URL, and delete
      expect(await realService.list(pgAuthB)).toHaveLength(0);
      await expect(realService.getDownloadUrl(pgAuthB, doc.id)).rejects.toThrow(NotFoundException);
      await expect(realService.remove(pgAuthB, doc.id)).rejects.toThrow(NotFoundException);

      // Tenant A retrieves real bytes via presigned URL & deletes both MinIO object and DB row
      const dl = await realService.getDownloadUrl(pgAuthA, doc.id, 120);
      const res = await fetch(dl.url);
      expect(res.status).toBe(200);
      expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);

      const dbRow = await adminPrisma.document.findUniqueOrThrow({ where: { id: doc.id } });
      expect(dbRow.storageBucket).toBe(process.env.S3_BUCKET);
      expect(await realService.remove(pgAuthA, doc.id)).toEqual({ deleted: true });
      expect(await adminPrisma.document.findUnique({ where: { id: doc.id } })).toBeNull();
      expect((await storage.headObject(pgOrgA, dbRow.storageKey)).exists).toBe(false);
    } finally {
      await adminPrisma.organization.deleteMany({ where: { id: { in: [pgOrgA, pgOrgB] } } });
      await adminPrisma.user.deleteMany({ where: { id: { in: [pgUserA, pgUserB] } } });
      await adminPrisma.$disconnect();
      await appPrisma.$disconnect();
    }
  });
});
