import { createServer, type AddressInfo } from 'node:net';
import { BadRequestException, ForbiddenException, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { AuthContext, DocumentEntityType, DocumentScanStatus, PermissionCode, Role } from '@fleetos/shared-types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { DocumentsService } from '../../src/documents/documents.service';
import { validateDocumentSignature } from '../../src/documents/file-signature';
import { assertTenantStorageKey, ObjectStorageService } from '../../src/documents/object-storage.service';
import { ClamAvTcpScanner, VirusScannerService } from '../../src/documents/virus-scanner.interface';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MaintenanceSweeperWorker } from '../../src/queues/maintenance-sweeper.worker';
import { RedisService } from '../../src/queues/redis.service';

describe('Phase F Document Storage, Magic Bytes, Quarantine & Expiry Worker (F-01 to F-05)', () => {
  const orgA = '11111111-1111-4111-8111-111111111111';
  const vehA = '22222222-2222-4222-8222-222222222222';
  const auth: AuthContext = {
    userId: 'u-1',
    sessionId: 's-1',
    organizationId: orgA,
    email: 'owner@acme.test',
    role: Role.ORG_OWNER,
    permissions: [PermissionCode.DOCUMENTS_READ, PermissionCode.DOCUMENTS_WRITE],
    isPlatformSuperAdmin: false,
  };

  afterEach(() => {
    delete process.env.S3_ENDPOINT;
    delete process.env.S3_BUCKET;
    delete process.env.S3_ACCESS_KEY_ID;
    delete process.env.S3_SECRET_ACCESS_KEY;
    delete process.env.AV_SCANNER;
  });

  it('F-02: validates genuine magic bytes and rejects disguised PE/ELF executables & MIME mismatches', () => {
    const validPdf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj');
    const validPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    expect(validateDocumentSignature(validPdf, 'application/pdf').detectedMimeType).toBe('application/pdf');
    expect(validateDocumentSignature(validPng, 'image/png').detectedMimeType).toBe('image/png');

    // Disguised Windows executable claimed as PDF
    const fakePdfExe = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
    expect(() => validateDocumentSignature(fakePdfExe, 'application/pdf')).toThrow(BadRequestException);
    // Disguised ELF binary claimed as image/png
    const fakePngElf = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
    expect(() => validateDocumentSignature(fakePngElf, 'image/png')).toThrow(BadRequestException);
    // PNG bytes claimed as PDF
    expect(() => validateDocumentSignature(validPng, 'application/pdf')).toThrow(BadRequestException);
  });

  it('F-03: rejects path traversal outside tenant prefix and signs bounded AWS SigV4 URLs', () => {
    expect(() => assertTenantStorageKey(orgA, `org/${orgA}/../other/doc.pdf`)).toThrow(BadRequestException);
    expect(() => assertTenantStorageKey(orgA, 'org/99999999-9999-4999-8999-999999999999/doc.pdf')).toThrow(
      BadRequestException,
    );

    process.env.S3_ENDPOINT = 'http://127.0.0.1:9000';
    process.env.S3_BUCKET = 'fleetos-docs';
    process.env.S3_ACCESS_KEY_ID = 'minio-test-key';
    process.env.S3_SECRET_ACCESS_KEY = 'minio-test-secret';

    const storage = new ObjectStorageService();
    const signed = storage.createPresignedGetUrl(
      orgA,
      `org/${orgA}/documents/abc.pdf`,
      99999,
      new Date('2026-12-15T12:00:00.000Z'),
    );
    expect(signed.url).toContain('X-Amz-Algorithm=AWS4-HMAC-SHA256');
    expect(signed.url).toContain('X-Amz-Expires=900'); // Clamped to <= 900s
    expect(signed.url).toContain('X-Amz-Signature=');
  });

  it('F-05: fails closed by quarantining unscanned/infected files and permitting downloads ONLY when CLEAN', async () => {
    const storedDocs = new Map<string, Record<string, unknown>>();
    const storageMock = {
      isConfigured: () => true,
      putObject: vi.fn().mockImplementation(async (_org: string, key: string, buf: Buffer) => ({
        bucket: 'fleetos-docs',
        storageKey: key,
        sha256Hex: 'a'.repeat(64),
        sizeBytes: buf.length,
      })),
      createPresignedGetUrl: vi.fn().mockReturnValue({
        url: 'http://127.0.0.1:9000/signed',
        expiresAt: '2026-12-15T12:05:00.000Z',
      }),
      headObject: vi.fn().mockResolvedValue({ exists: true }),
      deleteObject: vi.fn().mockResolvedValue(undefined),
    } as unknown as ObjectStorageService;

    const prisma = {
      runInTenantTransaction: vi.fn((_org: string, fn: (t: unknown) => Promise<unknown>) =>
        fn({
          vehicle: { findFirst: vi.fn().mockResolvedValue({ id: vehA }) },
          document: {
            create: vi.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => {
              const id = `doc-${storedDocs.size + 1}`;
              const row = { id, ...data, createdAt: new Date() };
              storedDocs.set(id, row);
              return row;
            }),
            findFirst: vi.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
              storedDocs.get(where.id) ?? null,
            ),
          },
        }),
      ),
    } as unknown as PrismaService;

    const scanner = new VirusScannerService();
    const service = new DocumentsService(
      prisma,
      { record: vi.fn() } as unknown as AuditService,
      storageMock,
      scanner,
    );

    const pdfBase64 = Buffer.from('%PDF-1.7\nsafe-content').toString('base64');

    // Default AV_SCANNER=none -> QUARANTINED (fail-closed)
    const quarantined = await service.upload(auth, {
      entityType: DocumentEntityType.VEHICLE,
      entityId: vehA,
      title: 'Policy Quarantined',
      category: 'INSURANCE',
      mimeType: 'application/pdf',
      contentBase64: pdfBase64,
    });
    expect(quarantined.scanStatus).toBe(DocumentScanStatus.QUARANTINED);
    expect(quarantined.downloadAllowed).toBe(false);
    await expect(service.getDownloadUrl(auth, quarantined.id)).rejects.toThrow(ForbiddenException);

    // INFECTED -> blocked
    scanner.setAdapter({
      engineName: 'mock-av',
      scanBuffer: async () => ({ status: DocumentScanStatus.INFECTED, engine: 'mock-av', detail: 'Eicar FOUND' }),
    });
    const infected = await service.upload(auth, {
      entityType: DocumentEntityType.VEHICLE,
      entityId: vehA,
      title: 'Policy Infected',
      category: 'INSURANCE',
      mimeType: 'application/pdf',
      contentBase64: pdfBase64,
    });
    expect(infected.downloadAllowed).toBe(false);
    await expect(service.getDownloadUrl(auth, infected.id)).rejects.toThrow(ForbiddenException);

    // CLEAN -> download URL permitted
    scanner.setAdapter({
      engineName: 'mock-av',
      scanBuffer: async () => ({ status: DocumentScanStatus.CLEAN, engine: 'mock-av', detail: 'OK' }),
    });
    const clean = await service.upload(auth, {
      entityType: DocumentEntityType.VEHICLE,
      entityId: vehA,
      title: 'Policy Clean',
      category: 'INSURANCE',
      mimeType: 'application/pdf',
      contentBase64: pdfBase64,
    });
    expect(clean.downloadAllowed).toBe(true);
    const dl = await service.getDownloadUrl(auth, clean.id);
    expect(dl.url).toBe('http://127.0.0.1:9000/signed');

    // Missing backing object -> 404 (never sign a dead URL)
    (storageMock.headObject as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ exists: false });
    await expect(service.getDownloadUrl(auth, clean.id)).rejects.toThrow(NotFoundException);
  });

  it('M-03: cleans up uploaded S3 object on DB failure and preserves DB row when object delete fails', async () => {
    const deleteObject = vi.fn().mockResolvedValue(undefined);
    const storageMock = {
      isConfigured: () => true,
      putObject: vi.fn().mockImplementation(async (_org: string, key: string, buf: Buffer) => ({
        bucket: 'fleetos-docs',
        storageKey: key,
        sha256Hex: 'b'.repeat(64),
        sizeBytes: buf.length,
      })),
      deleteObject,
    } as unknown as ObjectStorageService;

    const deleteMany = vi.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      runInTenantTransaction: vi.fn((_org: string, fn: (t: unknown) => Promise<unknown>) =>
        fn({
          vehicle: { findFirst: vi.fn().mockResolvedValue({ id: vehA }) },
          document: {
            create: vi.fn().mockRejectedValue(new Error('DB write failure')),
            findFirst: vi.fn().mockResolvedValue({
              id: 'doc-keep-1',
              organizationId: orgA,
              storageBucket: 'fleetos-docs',
              storageKey: `org/${orgA}/documents/obj-1`,
            }),
            deleteMany,
          },
        }),
      ),
    } as unknown as PrismaService;

    const service = new DocumentsService(
      prisma,
      { record: vi.fn() } as unknown as AuditService,
      storageMock,
      new VirusScannerService(),
    );

    await expect(
      service.upload(auth, {
        entityType: DocumentEntityType.VEHICLE,
        entityId: vehA,
        title: 'Rollback Policy',
        category: 'INSURANCE',
        mimeType: 'application/pdf',
        contentBase64: Buffer.from('%PDF-1.7\nrollback').toString('base64'),
      }),
    ).rejects.toThrow('DB write failure');
    expect(deleteObject).toHaveBeenCalledTimes(1);

    // Storage DELETE outage must NOT remove DB row (prevents silent orphaned objects)
    deleteObject.mockRejectedValueOnce(new ServiceUnavailableException('S3 down'));
    await expect(service.remove(auth, 'doc-keep-1')).rejects.toThrow(ServiceUnavailableException);
    expect(deleteMany).not.toHaveBeenCalled();

    // Recovery succeeds and deletes DB row cleanly
    deleteObject.mockResolvedValueOnce(undefined);
    expect(await service.remove(auth, 'doc-keep-1')).toEqual({ deleted: true });
    expect(deleteMany).toHaveBeenCalledTimes(1);
  });

  it('F-04: sweeps expiring documents per tenant and raises deduplicated DOCUMENT_EXPIRY alerts', async () => {
    const updateDoc = vi.fn().mockResolvedValue({});
    const alertCreate = vi.fn().mockResolvedValue({ id: 'alert-doc-1', deduplicated: false });
    const prisma = {
      runInTenantTransaction: vi.fn((_org: string, fn: (t: unknown) => Promise<unknown>) =>
        fn({
          document: {
            findMany: vi.fn().mockResolvedValue([
              {
                id: 'doc-exp-1',
                title: 'Fitness Cert',
                category: 'FITNESS',
                entityType: 'VEHICLE',
                entityId: vehA,
                expiresAt: new Date('2026-12-20T00:00:00.000Z'),
              },
            ]),
            update: updateDoc,
          },
        }),
      ),
    } as unknown as PrismaService;
    const worker = new MaintenanceSweeperWorker(
      { getConfig: () => ({ workersEnabled: false }) } as unknown as RedisService,
      prisma,
      { createOrDeduplicate: alertCreate } as unknown as AlertsService,
      { record: vi.fn() } as unknown as AuditService,
    );

    const res = await worker.sweepExpiringDocuments(new Date('2026-12-15T00:00:00.000Z'), 30, [orgA]);
    expect(res).toEqual({ organizationsScanned: 1, alertsRaised: 1, alertsDeduplicated: 0 });
    expect(alertCreate).toHaveBeenCalledTimes(1);
    expect(updateDoc).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'doc-exp-1' } }),
    );
  });

  it('F-05: ClamAvTcpScanner handles PING/PONG, OK, FOUND, oversized reply cap, premature close, and invalid ports fail-closed (live clamd BLOCKED)', async () => {
    expect(() => new ClamAvTcpScanner('127.0.0.1', 99999)).toThrow(/CLAMAV_PORT/);

    let replyMode: 'pong' | 'ok' | 'found' | 'huge' | 'drop' = 'pong';
    const mockClamd = createServer((socket) => {
      let data = '';
      socket.on('data', (chunk) => {
        data += chunk.toString('latin1');
        if (data.startsWith('zPING\0')) {
          socket.end('PONG\0');
        } else if (data.startsWith('zINSTREAM\0')) {
          if (replyMode === 'drop') {
            socket.destroy();
          } else if (replyMode === 'huge') {
            socket.end('A'.repeat(16 * 1024));
          } else if (replyMode === 'found' && data.includes('\0\0\0\0')) {
            socket.end('stream: Win.Test.EICAR_HDB-1 FOUND\0');
          } else if (replyMode === 'ok' && data.includes('\0\0\0\0')) {
            socket.end('stream: OK\0');
          }
        }
      });
    });

    await new Promise<void>((resolve) => mockClamd.listen(0, '127.0.0.1', () => resolve()));
    const { port } = mockClamd.address() as AddressInfo;
    try {
      const scanner = new ClamAvTcpScanner('127.0.0.1', port, 2_000);
      expect(await scanner.checkHealth()).toEqual({
        configured: true,
        healthy: true,
        status: 'connected',
        engine: 'clamav',
      });

      replyMode = 'ok';
      expect((await scanner.scanBuffer(Buffer.from('%PDF-1.7 clean'))).status).toBe(DocumentScanStatus.CLEAN);

      replyMode = 'found';
      const inf = await scanner.scanBuffer(Buffer.from('%PDF-1.7 test-sig'));
      expect(inf.status).toBe(DocumentScanStatus.INFECTED);
      expect(inf.detail).toContain('FOUND');

      replyMode = 'huge';
      expect((await scanner.scanBuffer(Buffer.from('%PDF-1.7 huge'))).status).toBe(DocumentScanStatus.SCAN_FAILED);

      replyMode = 'drop';
      expect((await scanner.scanBuffer(Buffer.from('%PDF-1.7 drop'))).status).toBe(DocumentScanStatus.SCAN_FAILED);
    } finally {
      await new Promise<void>((resolve) => mockClamd.close(() => resolve()));
    }

    // Unreachable daemon must fail closed in both scan and health check
    const unreachable = new ClamAvTcpScanner('127.0.0.1', port, 500);
    expect((await unreachable.scanBuffer(Buffer.from('%PDF-1.7'))).status).toBe(DocumentScanStatus.SCAN_FAILED);
    expect(await unreachable.checkHealth()).toMatchObject({
      configured: true,
      healthy: false,
      status: 'disconnected',
    });
  });
});
