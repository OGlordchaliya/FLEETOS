import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import {
  DocumentEntityType as PrismaDocEntityType,
  DocumentScanStatus as PrismaDocScanStatus,
  TripStatus as PrismaTripStatus,
  VehicleStatus as PrismaVehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  DocumentEntityType,
  DocumentScanStatus,
  PermissionCode,
  Role,
  TripStatus,
  VehicleStatus,
} from '@fleetos/shared-types';
import { validate } from 'class-validator';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { DocumentsService } from '../../src/documents/documents.service';
import { UploadDocumentDto } from '../../src/documents/dto/document.dto';
import { validateDocumentSignature } from '../../src/documents/file-signature';
import { ObjectStorageService } from '../../src/documents/object-storage.service';
import { DriversService } from '../../src/drivers/drivers.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { FuelService } from '../../src/fuel/fuel.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { TripsService } from '../../src/trips/trips.service';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

describe('Phase E Batch 1 — Security, DRIVER RBAC Scope & Database Integrity', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const driverUserId = '22222222-2222-4222-8222-222222222222';
  const driverId = '33333333-3333-4333-8333-333333333333';
  const otherDriverId = '44444444-4444-4444-8444-444444444444';
  const assignedVehicleId = '55555555-5555-4555-8555-555555555555';
  const unassignedVehicleId = '66666666-6666-4666-8666-666666666666';

  const driverAuth: AuthContext = {
    userId: driverUserId,
    sessionId: 'sess-driver',
    organizationId: orgId,
    email: 'driver@acme.test',
    role: Role.DRIVER,
    permissions: [
      PermissionCode.ORG_READ,
      PermissionCode.VEHICLES_READ,
      PermissionCode.TRIPS_READ,
      PermissionCode.TRIPS_SELF_UPDATE,
      PermissionCode.FUEL_WRITE,
      PermissionCode.DOCUMENTS_READ,
      PermissionCode.ALERTS_READ,
    ],
    isPlatformSuperAdmin: false,
  };

  const managerAuth: AuthContext = {
    userId: 'manager-1',
    sessionId: 'sess-mgr',
    organizationId: orgId,
    email: 'manager@acme.test',
    role: Role.FLEET_MANAGER,
    permissions: [
      PermissionCode.VEHICLES_READ,
      PermissionCode.VEHICLES_WRITE,
      PermissionCode.DRIVERS_READ,
      PermissionCode.DRIVERS_PII_READ,
      PermissionCode.DRIVERS_WRITE,
      PermissionCode.TRIPS_READ,
      PermissionCode.TRIPS_WRITE,
      PermissionCode.DOCUMENTS_READ,
      PermissionCode.DOCUMENTS_WRITE,
    ],
    isPlatformSuperAdmin: false,
  };

  it('AUDIT-NEW-40 (Trips): DRIVER can self-update own trip, fails closed on foreign trips & CANCELLED, and blocks TOCTOU race', async () => {
    const tripUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const tripFindUniqueOrThrow = vi.fn().mockResolvedValue({
      id: 'trip-own',
      organizationId: orgId,
      routeId: null,
      vehicleId: assignedVehicleId,
      driverId,
      status: PrismaTripStatus.IN_PROGRESS,
      origin: 'A',
      destination: 'B',
      plannedDeparture: new Date('2026-12-30T08:00:00Z'),
      expectedArrival: new Date('2026-12-30T12:00:00Z'),
      actualDeparture: new Date('2026-12-30T08:05:00Z'),
      actualArrival: null,
      distanceTravelledKm: null,
      createdAt: new Date(),
    });
    const tripEventCreate = vi.fn().mockResolvedValue({});

    let currentTripRow = {
      id: 'trip-own',
      organizationId: orgId,
      vehicleId: assignedVehicleId,
      driverId,
      status: PrismaTripStatus.ASSIGNED,
      actualDeparture: null,
    };

    const prisma = {
      runInTenantTransaction: vi.fn((_org: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          driver: { findFirst: vi.fn().mockResolvedValue({ id: driverId }) },
          vehicleAssignment: { findMany: vi.fn().mockResolvedValue([{ vehicleId: assignedVehicleId }]) },
          trip: {
            findFirst: vi.fn().mockImplementation(async () => currentTripRow),
            updateMany: tripUpdateMany,
            findUniqueOrThrow: tripFindUniqueOrThrow,
          },
          tripEvent: { create: tripEventCreate },
        }),
      ),
    } as unknown as PrismaService;

    const service = new TripsService(prisma, { record: vi.fn() } as unknown as AuditService);

    const updated = await service.updateStatus(driverAuth, 'trip-own', {
      status: TripStatus.IN_PROGRESS,
    });
    expect(updated.status).toBe(TripStatus.IN_PROGRESS);
    expect(tripUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'trip-own', organizationId: orgId, status: PrismaTripStatus.ASSIGNED },
      }),
    );

    // Driver cannot CANCEL even their own trip
    await expect(
      service.updateStatus(driverAuth, 'trip-own', { status: TripStatus.CANCELLED }),
    ).rejects.toThrow(ForbiddenException);

    // Driver cannot update another driver's trip
    currentTripRow = {
      id: 'trip-other',
      organizationId: orgId,
      vehicleId: assignedVehicleId,
      driverId: otherDriverId,
      status: PrismaTripStatus.ASSIGNED,
      actualDeparture: null,
    };
    await expect(
      service.updateStatus(driverAuth, 'trip-other', { status: TripStatus.IN_PROGRESS }),
    ).rejects.toThrow(ForbiddenException);

    // Concurrent status race triggers ConflictException cleanly
    currentTripRow = {
      id: 'trip-own',
      organizationId: orgId,
      vehicleId: assignedVehicleId,
      driverId,
      status: PrismaTripStatus.ASSIGNED,
      actualDeparture: null,
    };
    tripUpdateMany.mockResolvedValueOnce({ count: 0 });
    await expect(
      service.updateStatus(driverAuth, 'trip-own', { status: TripStatus.IN_PROGRESS }),
    ).rejects.toThrow(ConflictException);
  });

  it('AUDIT-NEW-40 (Documents): restricts DRIVER download/listing strictly to own driver & assigned vehicle documents', async () => {
    const docFindMany = vi.fn().mockResolvedValue([]);
    let activeDoc: {
      id: string;
      organizationId: string;
      entityType: PrismaDocEntityType;
      entityId: string;
      scanStatus: PrismaDocScanStatus;
      storageBucket: string | null;
      storageKey: string;
      mimeType: string;
      title: string;
    } = {
      id: 'doc-own-driver',
      organizationId: orgId,
      entityType: PrismaDocEntityType.DRIVER,
      entityId: driverId,
      scanStatus: PrismaDocScanStatus.CLEAN,
      storageBucket: 'bucket',
      storageKey: `org/${orgId}/documents/own.pdf`,
      mimeType: 'application/pdf',
      title: 'My Licence',
    };

    const prisma = {
      runInTenantTransaction: vi.fn((_org: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          driver: { findFirst: vi.fn().mockResolvedValue({ id: driverId }) },
          vehicleAssignment: { findMany: vi.fn().mockResolvedValue([{ vehicleId: assignedVehicleId }]) },
          document: {
            findMany: docFindMany,
            findFirst: vi.fn().mockImplementation(async () => activeDoc),
          },
        }),
      ),
    } as unknown as PrismaService;

    const storage = {
      isConfigured: () => true,
      headObject: vi.fn().mockResolvedValue({ exists: true }),
      createPresignedGetUrl: vi.fn().mockReturnValue({
        url: 'https://s3.test/signed',
        expiresAt: '2026-12-30T12:00:00Z',
      }),
    } as unknown as ObjectStorageService;

    const docsService = new DocumentsService(
      prisma,
      { record: vi.fn() } as unknown as AuditService,
      storage,
    );

    // Listing injects strict driver/assigned-vehicle scope filter
    await docsService.list(driverAuth);
    expect(docFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { entityType: PrismaDocEntityType.DRIVER, entityId: driverId },
            { entityType: PrismaDocEntityType.VEHICLE, entityId: { in: [assignedVehicleId] } },
          ],
        }),
        take: 200,
      }),
    );

    // Own driver doc -> allowed
    const signedOwn = await docsService.getDownloadUrl(driverAuth, 'doc-own-driver');
    expect(signedOwn.url).toBe('https://s3.test/signed');

    // Other driver's doc -> FORBIDDEN
    activeDoc = {
      ...activeDoc,
      id: 'doc-other-driver',
      entityType: PrismaDocEntityType.DRIVER,
      entityId: otherDriverId,
    };
    await expect(docsService.getDownloadUrl(driverAuth, 'doc-other-driver')).rejects.toThrow(
      ForbiddenException,
    );

    // Unassigned vehicle doc -> FORBIDDEN
    activeDoc = {
      ...activeDoc,
      id: 'doc-other-veh',
      entityType: PrismaDocEntityType.VEHICLE,
      entityId: unassignedVehicleId,
    };
    await expect(docsService.getDownloadUrl(driverAuth, 'doc-other-veh')).rejects.toThrow(
      ForbiddenException,
    );

    // Organization doc -> FORBIDDEN for DRIVER
    activeDoc = {
      ...activeDoc,
      id: 'doc-org',
      entityType: PrismaDocEntityType.ORGANIZATION,
      entityId: orgId,
    };
    await expect(docsService.getDownloadUrl(driverAuth, 'doc-org')).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('AUDIT-NEW-41 (Documents Validation): scans full >4KB CSV payload and enforces @IsBase64()', async () => {
    const padding = Buffer.from('a,b,c\n' + 'x,y,z\n'.repeat(1000)); // > 6000 bytes
    const badTailCsv = Buffer.concat([padding, Buffer.from('\x00malicious')]);
    expect(() => validateDocumentSignature(badTailCsv, 'text/csv')).toThrow(BadRequestException);

    const dto = new UploadDocumentDto();
    dto.entityType = DocumentEntityType.DRIVER;
    dto.entityId = driverId;
    dto.title = 'Licence PDF';
    dto.category = 'LICENCE';
    dto.mimeType = 'application/pdf';
    dto.contentBase64 = 'not-valid-base64!!!';

    const errors = await validate(dto);
    expect(errors.some((e) => e.property === 'contentBase64')).toBe(true);
  });

  it('Enforces single active vehicle assignment per driver, unassigns cleanly, and audits driver archive', async () => {
    const assignmentCreate = vi.fn().mockResolvedValue({});
    const assignmentUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const auditRecord = vi.fn().mockResolvedValue(undefined);

    const prisma = {
      runInTenantTransaction: vi.fn((_org: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          vehicle: {
            findFirst: vi.fn().mockResolvedValue({
              id: unassignedVehicleId,
              organizationId: orgId,
              status: PrismaVehicleStatus.ACTIVE,
              odometerKm: 1000,
            }),
            update: vi.fn().mockResolvedValue({
              id: unassignedVehicleId,
              organizationId: orgId,
              registrationNumber: 'MH-02',
              name: 'Truck',
              vehicleType: 'Truck',
              manufacturer: 'Tata',
              model: 'Prima',
              year: 2025,
              fuelType: 'DIESEL',
              odometerKm: 1000,
              status: PrismaVehicleStatus.ARCHIVED,
              insuranceExpiry: null,
              registrationExpiry: null,
              fitnessExpiry: null,
              permitExpiry: null,
              pollutionExpiry: null,
              createdAt: new Date(),
              updatedAt: new Date(),
              assignments: [],
            }),
          },
          driver: {
            findFirst: vi.fn().mockResolvedValue({
              id: driverId,
              organizationId: orgId,
              employmentStatus: 'ACTIVE',
              employeeId: 'DRV-01',
            }),
            update: vi.fn().mockResolvedValue({}),
          },
          vehicleAssignment: {
            findFirst: vi.fn().mockResolvedValue({ vehicleId: assignedVehicleId }),
            updateMany: assignmentUpdateMany,
            create: assignmentCreate,
          },
        }),
      ),
    } as unknown as PrismaService;

    const vehiclesService = new VehiclesService(
      prisma,
      { assertVehicleQuota: vi.fn() } as unknown as EntitlementService,
      { record: auditRecord } as unknown as AuditService,
    );

    // Driver already actively assigned to another vehicle -> ConflictException
    await expect(
      vehiclesService.assignDriver(managerAuth, unassignedVehicleId, { driverId }),
    ).rejects.toThrow(ConflictException);
    expect(assignmentCreate).not.toHaveBeenCalled();

    // Unassign works cleanly and audits
    const unassigned = await vehiclesService.unassignDriver(managerAuth, unassignedVehicleId);
    expect(unassigned).toEqual({ unassigned: true, vehicleId: unassignedVehicleId });
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'VEHICLE_DRIVER_UNASSIGNED' }),
      expect.any(Object),
    );

    // Driver archive emits DRIVER_ARCHIVED audit log
    const driversService = new DriversService(
      prisma,
      { record: auditRecord } as unknown as AuditService,
    );
    await driversService.archive(managerAuth, driverId);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'DRIVER_ARCHIVED', resourceId: driverId }),
      expect.any(Object),
    );
  });

  it('Enforces FuelService driverId tenant verification and DRIVER self-binding', async () => {
    const prisma = {
      runInTenantTransaction: vi.fn((_org: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          vehicle: { findFirst: vi.fn().mockResolvedValue({ id: assignedVehicleId }) },
          driver: { findFirst: vi.fn().mockResolvedValue({ id: driverId }) },
          vehicleAssignment: { findMany: vi.fn().mockResolvedValue([]) },
        }),
      ),
    } as unknown as PrismaService;

    const fuelService = new FuelService(prisma, { record: vi.fn() } as unknown as AuditService);

    await expect(
      fuelService.create(driverAuth, {
        vehicleId: assignedVehicleId,
        driverId: otherDriverId,
        liters: 30,
        costAmount: 50,
        odometerKm: 1500,
      }),
    ).rejects.toThrow(ForbiddenException);
  });
});
