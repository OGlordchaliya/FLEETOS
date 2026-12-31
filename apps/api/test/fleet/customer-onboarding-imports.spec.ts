import { deflateRawSync } from 'node:zlib';
import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { AuthContext, FuelType, ImportEntityType, ImportJobStatus, ImportSourceFormat, PermissionCode, Role } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { AuthService } from '../../src/auth/auth.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { ImportsService } from '../../src/imports/imports.service';
import { parseXlsxBuffer, sanitizeSpreadsheetCell } from '../../src/imports/tabular-parser';
import { OrganizationsService } from '../../src/organizations/organizations.service';
import { PrismaService } from '../../src/prisma/prisma.service';

/**
 * Builds a genuine minimal OOXML .xlsx ZIP archive in memory (no third-party packages)
 * so parser, serial dates, sharedStrings, and XXE/macro defenses are tested against real ZIP structures.
 */
function buildTestXlsx(entries: Array<{ name: string; content: string | Buffer }>): Buffer {
  function crc32(buf: Buffer): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      crc ^= buf[i]!;
      for (let b = 0; b < 8; b += 1) {
        crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
      }
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const item of entries) {
    const raw = typeof item.content === 'string' ? Buffer.from(item.content, 'utf8') : item.content;
    const compressed = deflateRawSync(raw);
    const nameBuf = Buffer.from(item.name, 'utf8');
    const crc = crc32(raw);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);

    const localFull = Buffer.concat([local, nameBuf, compressed]);
    localParts.push(localFull);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt32LE(offset, 42);

    centralParts.push(Buffer.concat([central, nameBuf]));
    offset += localFull.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

describe('Phase E Batch 1C & 1D — Customer Onboarding & Secure CSV/Excel Data Imports', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const auth: AuthContext = {
    userId: 'owner-1',
    sessionId: 'sess-1',
    organizationId: orgId,
    email: 'owner@acme.test',
    role: Role.ORG_OWNER,
    permissions: [
      PermissionCode.ORG_READ,
      PermissionCode.ORG_MANAGE,
      PermissionCode.VEHICLES_WRITE,
      PermissionCode.DRIVERS_WRITE,
      PermissionCode.FUEL_WRITE,
      PermissionCode.TRIPS_WRITE,
    ],
    isPlatformSuperAdmin: false,
  };

  it('Computes honest database-backed Customer Onboarding Progress with zero fabricated records & validates timezone/profile updates', async () => {
    const orgRow = {
      id: orgId,
      name: 'New Co',
      slug: 'new-co',
      timezone: 'UTC',
      currency: 'USD',
      distanceUnit: 'KM' as const,
      contactEmail: null,
      contactPhone: null,
      countryCode: null,
      fleetSizeTarget: null,
      onboardingCompletedAt: null,
      onboardingDismissedAt: null,
    };

    const orgUpdate = vi.fn().mockImplementation(async ({ data }) => ({ ...orgRow, ...data }));
    const auditRecord = vi.fn().mockResolvedValue(undefined);

    const prisma = {
      getAuthClient: () => ({
        user: { findUnique: vi.fn().mockResolvedValue({ mfaEnabled: false }) },
      }),
      runInTenantTransaction: vi.fn((_o: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          organization: { findUnique: vi.fn().mockResolvedValue(orgRow), update: orgUpdate },
          vehicle: { count: vi.fn().mockResolvedValue(0) },
          driver: { count: vi.fn().mockResolvedValue(0) },
          vehicleAssignment: { count: vi.fn().mockResolvedValue(0) },
          trip: { count: vi.fn().mockResolvedValue(0) },
          route: { count: vi.fn().mockResolvedValue(0) },
          fuelRecord: { count: vi.fn().mockResolvedValue(0) },
          maintenanceSchedule: { count: vi.fn().mockResolvedValue(0) },
          organizationMembership: { count: vi.fn().mockResolvedValue(1) },
          organizationInvitation: { count: vi.fn().mockResolvedValue(0) },
          integrationConfig: { count: vi.fn().mockResolvedValue(0) },
        }),
      ),
    } as unknown as PrismaService;

    const orgService = new OrganizationsService(
      prisma,
      {} as unknown as AuthService,
      { record: auditRecord } as unknown as AuditService,
      {} as unknown as EntitlementService,
      new EncryptionService(),
    );

    // Rejects invalid timezone
    await expect(
      orgService.updateOrganizationProfile(auth, { timezone: 'Invalid/Zone_123' }),
    ).rejects.toThrow(BadRequestException);

    // Honest empty organization starts at 0/6 completed (0%), optional GPS marked non-required
    const status = await orgService.getOnboardingStatus(auth);
    expect(status.completedRequiredSteps).toBe(0);
    expect(status.totalRequiredSteps).toBe(6);
    expect(status.isCompleted).toBe(false);
    expect(status.steps.find((s) => s.key === 'optional_gps')?.required).toBe(false);

    // Valid profile update records audit
    const updated = await orgService.updateOrganizationProfile(auth, {
      timezone: 'Asia/Kolkata',
      currency: 'inr',
      countryCode: 'in',
      fleetSizeTarget: 15,
    });
    expect(updated.currency).toBe('INR');
    expect(updated.countryCode).toBe('IN');
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'ORG_PROFILE_UPDATED' }),
      expect.any(Object),
    );
  });

  it('Previews CSV with column mapping, detects intra-file & DB duplicates, validates rows, exports formula-safe error CSV, enforces quota, commits & safely rolls back', async () => {
    const storedJobs = new Map<string, Record<string, unknown>>();
    const createdVehicles: string[] = [];

    const prisma = {
      runInTenantTransaction: vi.fn((_o: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          vehicle: {
            findMany: vi.fn().mockResolvedValue([{ registrationNumber: 'EXISTING-01' }]),
            count: vi.fn().mockResolvedValue(1),
            create: vi.fn().mockImplementation(async ({ data }) => {
              const id = `veh-imp-${createdVehicles.length + 1}`;
              createdVehicles.push(id);
              return { id, ...data };
            }),
            deleteMany: vi.fn().mockResolvedValue({ count: createdVehicles.length }),
          },
          vehicleAssignment: { count: vi.fn().mockResolvedValue(0) },
          trip: { count: vi.fn().mockResolvedValue(0) },
          fuelRecord: { count: vi.fn().mockResolvedValue(0) },
          maintenanceRecord: { count: vi.fn().mockResolvedValue(0) },
          maintenanceSchedule: { count: vi.fn().mockResolvedValue(0) },
          gpsDevice: { count: vi.fn().mockResolvedValue(0) },
          dataImportJob: {
            create: vi.fn().mockImplementation(async ({ data }) => {
              const id = '10000000-0000-4000-8000-000000000001';
              const row = { id, ...data, executedAt: null, createdAt: new Date() };
              storedJobs.set(id, row);
              return row;
            }),
            findFirst: vi.fn().mockImplementation(async ({ where }: { where: { id: string } }) =>
              storedJobs.get(where.id) ?? null,
            ),
            update: vi.fn().mockImplementation(async ({ where, data }) => {
              const existing = storedJobs.get(where.id)!;
              const next = { ...existing, ...data };
              storedJobs.set(where.id, next);
              return next;
            }),
          },
        }),
      ),
    } as unknown as PrismaService;

    const assertBatchQuota = vi.fn().mockResolvedValue(undefined);
    const service = new ImportsService(
      prisma,
      { assertVehicleCapacityForBatch: assertBatchQuota } as unknown as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
    );

    // 1. Preview bad CSV with custom column header & validation error -> execute must block
    const badCsv = [
      'PlateNo,Unit,Type,Make,Model,Year',
      'MH-12-NEW-1,Truck A,Heavy Truck,Tata,Prima,1800', // invalid year error!
      'EXISTING-01,Truck B,Heavy Truck,Tata,Prima,2024', // DB duplicate
    ].join('\n');

    const badPreview = await service.previewImport(auth, {
      entityType: ImportEntityType.VEHICLES,
      sourceFormat: ImportSourceFormat.CSV,
      fileName: 'bad-fleet.csv',
      contentBase64: Buffer.from(badCsv).toString('base64'),
      columnMapping: {
        registrationNumber: 'PlateNo',
        name: 'Unit',
        vehicleType: 'Type',
        manufacturer: 'Make',
        model: 'Model',
      },
    });
    expect(badPreview.summary.errorRows).toBe(1);
    expect(badPreview.summary.duplicateRows).toBe(1);
    await expect(service.executeImport(auth, badPreview.id, { skipDuplicates: true })).rejects.toThrow(
      BadRequestException,
    );

    // Neutralizes CSV formula trigger
    expect(sanitizeSpreadsheetCell('=CMD()')).toBe('"\'=CMD()"');

    // 2. Clean CSV with intra-file duplicate & valid row -> skipDuplicates: false rejects, skipDuplicates: true commits
    const cleanCsv = [
      'registrationNumber,name,vehicleType,manufacturer,model,year,fuelType,odometerKm',
      'MH-12-NEW-2,Truck 2,Heavy Truck,Volvo,FH,2025,DIESEL,150',
      'MH-12-NEW-2,Truck 2 Dup,Heavy Truck,Volvo,FH,2025,DIESEL,150',
    ].join('\n');

    const goodPreview = await service.previewImport(auth, {
      entityType: ImportEntityType.VEHICLES,
      sourceFormat: ImportSourceFormat.CSV,
      fileName: 'clean-fleet.csv',
      contentBase64: Buffer.from(cleanCsv).toString('base64'),
    });
    expect(goodPreview.summary.validRows).toBe(1);
    expect(goodPreview.summary.duplicateRows).toBe(1);

    await expect(
      service.executeImport(auth, goodPreview.id, { skipDuplicates: false }),
    ).rejects.toThrow(ConflictException);

    const completed = await service.executeImport(auth, goodPreview.id, { skipDuplicates: true });
    expect(completed.status).toBe(ImportJobStatus.COMPLETED);
    expect(completed.summary.importedRows).toBe(1);
    expect(assertBatchQuota).toHaveBeenCalledWith(orgId, 1, expect.any(Object));

    // Roll back cleanly when unreferenced
    const rolledBack = await service.rollbackImport(auth, completed.id);
    expect(rolledBack.status).toBe(ImportJobStatus.ROLLED_BACK);
  });

  it('Parses real OOXML .xlsx archives safely and rejects macro-enabled or XXE payloads', () => {
    const validXlsx = buildTestXlsx([
      {
        name: 'xl/sharedStrings.xml',
        content:
          '<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>employeeId</t></si><si><t>fullName</t></si><si><t>licenceNumber</t></si><si><t>licenceExpiry</t></si><si><t>DRV-X1</t></si><si><t>Anil Kumar</t></si><si><t>DL-998877</t></si></sst>',
      },
      {
        name: 'xl/workbook.xml',
        content:
          '<?xml version="1.0"?><workbook><sheets><sheet name="Drivers" sheetId="1" r:id="rId1"/></sheets></workbook>',
      },
      {
        name: 'xl/_rels/workbook.xml.rels',
        content:
          '<?xml version="1.0"?><Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      },
      {
        name: 'xl/worksheets/sheet1.xml',
        content:
          '<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c><c r="D1" t="s"><v>3</v></c></row><row r="2"><c r="A2" t="s"><v>4</v></c><c r="B2" t="s"><v>5</v></c><c r="C2" t="s"><v>6</v></c><c r="D2"><v>46023</v></c></row></sheetData></worksheet>',
      },
    ]);

    const sheet = parseXlsxBuffer(validXlsx);
    expect(sheet.headers).toEqual(['employeeId', 'fullName', 'licenceNumber', 'licenceExpiry']);
    expect(sheet.rows[0]).toEqual({
      employeeId: 'DRV-X1',
      fullName: 'Anil Kumar',
      licenceNumber: 'DL-998877',
      licenceExpiry: '46023',
    });

    // Reject macro-enabled workbook
    const macroXlsx = buildTestXlsx([{ name: 'xl/vbaProject.bin', content: 'macro-bytes' }]);
    expect(() => parseXlsxBuffer(macroXlsx)).toThrow(BadRequestException);

    // Reject XXE DOCTYPE/ENTITY injection
    const xxeXlsx = buildTestXlsx([
      {
        name: 'xl/worksheets/sheet1.xml',
        content: '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><worksheet/>',
      },
    ]);
    expect(() => parseXlsxBuffer(xxeXlsx)).toThrow(BadRequestException);

    // Verify FuelType exported intact
    expect(FuelType.DIESEL).toBe('DIESEL');
  });

  it('Blocks viewer/driver from unauthorized data import preview', async () => {
    const driverOnly: AuthContext = {
      ...auth,
      role: Role.DRIVER,
      permissions: [PermissionCode.TRIPS_READ, PermissionCode.TRIPS_SELF_UPDATE],
    };
    const service = new ImportsService(
      {} as unknown as PrismaService,
      {} as unknown as EntitlementService,
      {} as unknown as AuditService,
    );

    await expect(
      service.previewImport(driverOnly, {
        entityType: ImportEntityType.VEHICLES,
        sourceFormat: ImportSourceFormat.CSV,
        fileName: 'test.csv',
        contentBase64: Buffer.from('a,b\n1,2').toString('base64'),
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});
