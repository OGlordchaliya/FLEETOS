import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { VehicleStatus } from '@prisma/client';
import { AuthContext, PermissionCode, Role, TelemetryDataSource } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { GeofencesService } from '../../src/geofences/geofences.service';
import { GpsService } from '../../src/gps/gps.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { TelemetryGateway } from '../../src/gps/telemetry.gateway';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('TelemetryProcessor & GPS Security', () => {
  const orgId = '11111111-1111-1111-1111-111111111111';
  const cfgId = '22222222-2222-2222-2222-222222222222';
  const encryptionService = new EncryptionService(
    Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'),
  );

  it('deduplicates duplicate timestamps, rejects archived vehicles, and prevents out-of-order overwrites on VehicleLocation', async () => {
    const upsertLocation = vi.fn().mockResolvedValue({});
    const createEvent = vi.fn().mockResolvedValue({});
    const broadcastMock = vi.fn();

    const txDuplicate = {
      gpsDevice: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'dev-1',
          vehicleId: 'veh-1',
          deviceIdentifier: 'HW-1',
          isSimulated: false,
          vehicle: {
            id: 'veh-1',
            organizationId: orgId,
            archivedAt: null,
            status: VehicleStatus.ACTIVE,
          },
        }),
      },
      telemetryEvent: {
        findUnique: vi.fn().mockResolvedValue({ id: 'existing-ev' }),
      },
    };

    const prismaDup = {
      runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof txDuplicate) => Promise<unknown>) =>
        fn(txDuplicate),
      ),
    } as unknown as PrismaService;

    const processorDup = new TelemetryProcessorService(
      prismaDup,
      { evaluateTelemetryPoint: vi.fn() } as unknown as GeofencesService,
      { createOrDeduplicate: vi.fn() } as unknown as AlertsService,
      { broadcastTelemetry: broadcastMock } as unknown as TelemetryGateway,
    );

    const dupOutcome = await processorDup.processReadings(orgId, cfgId, [
      {
        deviceIdentifier: 'HW-1',
        latitude: 19.076,
        longitude: 72.8777,
        recordedAt: '2026-12-05T09:00:00Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      },
    ]);
    expect(dupOutcome.duplicates).toBe(1);
    expect(dupOutcome.accepted).toBe(0);
    expect(broadcastMock).not.toHaveBeenCalled();

    // Archived vehicle bound to device MUST be rejected and never insert telemetry
    const txArchived = {
      gpsDevice: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'dev-1',
          vehicleId: 'veh-arch',
          deviceIdentifier: 'HW-1',
          isSimulated: false,
          vehicle: {
            id: 'veh-arch',
            organizationId: orgId,
            archivedAt: new Date('2026-12-01T00:00:00Z'),
            status: VehicleStatus.ARCHIVED,
          },
        }),
      },
      telemetryEvent: { create: vi.fn() },
    };
    const prismaArch = {
      runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof txArchived) => Promise<unknown>) =>
        fn(txArchived),
      ),
    } as unknown as PrismaService;
    const processorArch = new TelemetryProcessorService(
      prismaArch,
      { evaluateTelemetryPoint: vi.fn() } as unknown as GeofencesService,
      { createOrDeduplicate: vi.fn() } as unknown as AlertsService,
      { broadcastTelemetry: broadcastMock } as unknown as TelemetryGateway,
    );
    const archOutcome = await processorArch.processReadings(orgId, cfgId, [
      {
        deviceIdentifier: 'HW-1',
        latitude: 19.076,
        longitude: 72.8777,
        recordedAt: '2026-12-05T09:05:00Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      },
    ]);
    expect(archOutcome.rejected).toBe(1);
    expect(archOutcome.accepted).toBe(0);
    expect(txArchived.telemetryEvent.create).not.toHaveBeenCalled();

    // Out-of-order reading (older than existing VehicleLocation.recordedAt)
    const txOutOfOrder = {
      gpsDevice: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'dev-1',
          vehicleId: 'veh-1',
          deviceIdentifier: 'HW-1',
          isSimulated: false,
          vehicle: {
            id: 'veh-1',
            organizationId: orgId,
            archivedAt: null,
            status: VehicleStatus.ACTIVE,
          },
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      telemetryEvent: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: createEvent,
      },
      vehicleLocation: {
        findUnique: vi.fn().mockResolvedValue({ recordedAt: new Date('2026-12-05T09:30:00Z') }),
        upsert: upsertLocation,
      },
      integrationConfig: {
        update: vi.fn().mockResolvedValue({}),
      },
    };

    const prismaOoo = {
      runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof txOutOfOrder) => Promise<unknown>) =>
        fn(txOutOfOrder),
      ),
    } as unknown as PrismaService;

    const processorOoo = new TelemetryProcessorService(
      prismaOoo,
      { evaluateTelemetryPoint: vi.fn().mockResolvedValue([]) } as unknown as GeofencesService,
      { createOrDeduplicate: vi.fn() } as unknown as AlertsService,
      { broadcastTelemetry: broadcastMock } as unknown as TelemetryGateway,
    );

    const oooOutcome = await processorOoo.processReadings(orgId, cfgId, [
      {
        deviceIdentifier: 'HW-1',
        latitude: 19.076,
        longitude: 72.8777,
        recordedAt: '2026-12-05T09:10:00Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      },
    ]);

    expect(oooOutcome.accepted).toBe(1);
    expect(createEvent).toHaveBeenCalledTimes(1);
    expect(upsertLocation).not.toHaveBeenCalled();
  });

  it('rejects GPS webhooks with invalid HMAC-SHA256 signatures', async () => {
    const encrypted = encryptionService.encryptSecret(
      JSON.stringify({ webhookSecret: 'valid-secret-key-2026' }),
      `${orgId}:GENERIC_WEBHOOK`,
    );

    const resolvedConfig = {
      id: cfgId,
      organizationId: orgId,
      status: 'ACTIVE',
      credentialsEncrypted: encrypted,
      provider: { code: 'GENERIC_WEBHOOK', integrationMode: 'GENERIC_WEBHOOK' },
    };
    const prisma = {
      resolveActiveWebhookIntegration: vi.fn().mockResolvedValue(resolvedConfig),
    } as unknown as PrismaService;

    const gpsService = new GpsService(
      prisma,
      encryptionService,
      {} as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      {} as TelemetryProcessorService,
    );

    const timestamp = String(Math.floor(Date.now() / 1000));
    await expect(
      gpsService.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody: Buffer.from('{}', 'utf8'),
        headers: {
          fleetosSignature: `sha256=${'a'.repeat(64)}`,
          fleetosTimestamp: timestamp,
        },
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('blocks GPS simulator ticks in production when ENABLE_GPS_SIMULATOR is not true', async () => {
    const prevEnv = process.env.NODE_ENV;
    const prevSim = process.env.ENABLE_GPS_SIMULATOR;
    process.env.NODE_ENV = 'production';
    process.env.ENABLE_GPS_SIMULATOR = 'false';

    const gpsService = new GpsService(
      {} as PrismaService,
      encryptionService,
      {} as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      {} as TelemetryProcessorService,
    );

    const auth: AuthContext = {
      userId: 'u-1',
      sessionId: 's-1',
      organizationId: orgId,
      email: 'admin@acme.com',
      role: Role.ORG_ADMIN,
      permissions: [PermissionCode.INTEGRATIONS_MANAGE],
      isPlatformSuperAdmin: false,
    };

    try {
      await expect(
        gpsService.ingestSimulatorTick(auth, {
          deviceId: '33333333-3333-3333-3333-333333333333',
          latitude: 19.076,
          longitude: 72.8777,
        }),
      ).rejects.toThrow(ForbiddenException);
    } finally {
      process.env.NODE_ENV = prevEnv;
      process.env.ENABLE_GPS_SIMULATOR = prevSim;
    }
  });
});
