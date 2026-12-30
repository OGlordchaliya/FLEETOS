import { ForbiddenException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { Prisma, VehicleStatus } from '@prisma/client';
import {
  AuthContext,
  IngestProtocol,
  PermissionCode,
  Role,
  TelemetryDataSource,
} from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { GeofencesService } from '../../src/geofences/geofences.service';
import { GenericWebhookGpsAdapter } from '../../src/gps/adapters/gps-provider-adapter.interface';
import { GpsService } from '../../src/gps/gps.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { TelemetryGateway } from '../../src/gps/telemetry.gateway';
import { PrismaService } from '../../src/prisma/prisma.service';
import type { TelemetryQueueService } from '../../src/queues/telemetry-queue.service';

describe('TelemetryProcessor & GPS Security', () => {
  const orgId = '11111111-1111-1111-1111-111111111111';
  const cfgId = '22222222-2222-2222-2222-222222222222';
  const encryptionService = new EncryptionService(
    Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'),
  );

  it('deduplicates duplicate timestamps, rejects archived vehicles, and prevents out-of-order overwrites on VehicleLocation', async () => {
    const upsertLocation = vi.fn().mockResolvedValue({});
    const createEventsMany = vi.fn().mockResolvedValue({ count: 1 });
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
      telemetryEvent: { createMany: vi.fn() },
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
    expect(txArchived.telemetryEvent.createMany).not.toHaveBeenCalled();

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
        createMany: createEventsMany,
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
    expect(createEventsMany).toHaveBeenCalledTimes(1);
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

  it('persists canonical fuelLevelPct/sensors/ingestProtocol and skips concurrent duplicates with skipDuplicates without aborting TX', async () => {
    const createEventsMany = vi
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 1 });
    const upsertLocation = vi.fn().mockResolvedValue({});
    const broadcastMock = vi.fn();

    const tx = {
      gpsDevice: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'dev-1',
          vehicleId: 'veh-1',
          deviceIdentifier: 'HW-CANON-1',
          isSimulated: false,
          lastTelemetryAt: null,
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
        createMany: createEventsMany,
      },
      vehicleLocation: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: upsertLocation,
      },
      integrationConfig: {
        update: vi.fn().mockResolvedValue({}),
      },
    };

    const prisma = {
      runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
    } as unknown as PrismaService;

    const processor = new TelemetryProcessorService(
      prisma,
      { evaluateTelemetryPoint: vi.fn().mockResolvedValue([]) } as unknown as GeofencesService,
      { createOrDeduplicate: vi.fn() } as unknown as AlertsService,
      { broadcastTelemetry: broadcastMock } as unknown as TelemetryGateway,
    );

    const adapter = new GenericWebhookGpsAdapter();
    const validReadings = adapter.normalizePayload([
      {
        deviceIdentifier: 'HW-CANON-1',
        lat: 19.076,
        lng: 72.8777,
        speedKmh: 52,
        fuelLevelPct: 74.5,
        sensors: { coolantTempC: 88, doorOpen: false },
        recordedAt: '2026-12-09T05:00:00Z',
      },
      {
        deviceIdentifier: 'HW-CANON-1',
        lat: 19.077,
        lng: 72.878,
        speedKmh: 54,
        recordedAt: '2026-12-09T05:01:00Z',
      },
      {
        deviceIdentifier: 'HW-CANON-1',
        lat: 19.0785,
        lng: 72.8795,
        speedKmh: 56,
        recordedAt: '2026-12-09T05:01:30Z',
      },
    ]);

    const outcome = await processor.processReadings(orgId, cfgId, [
      ...validReadings,
      {
        deviceIdentifier: 'HW-CANON-1',
        latitude: 19.078,
        longitude: 72.879,
        fuelLevelPct: 125, // Out-of-range fuel% must reject cleanly
        recordedAt: '2026-12-09T05:02:00Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      },
    ]);

    expect(outcome.accepted).toBe(2);
    expect(outcome.duplicates).toBe(1);
    expect(outcome.rejected).toBe(1);
    expect(outcome.telemetry[0]?.fuelLevelPct).toBe(74.5);
    expect(outcome.telemetry[0]?.sensors).toEqual({ coolantTempC: 88, doorOpen: false });
    expect(outcome.telemetry[0]?.ingestProtocol).toBe(IngestProtocol.WEBHOOK);
    expect(createEventsMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        skipDuplicates: true,
        data: [
          expect.objectContaining({
            fuelLevelPct: 74.5,
            sensorsJson: { coolantTempC: 88, doorOpen: false },
            ingestProtocol: IngestProtocol.WEBHOOK,
          }),
        ],
      }),
    );
    expect(upsertLocation).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          fuelLevelPct: 74.5,
          sensorsJson: { coolantTempC: 88, doorOpen: false },
          ingestProtocol: IngestProtocol.WEBHOOK,
        }),
        update: expect.objectContaining({
          sensorsJson: { coolantTempC: 88, doorOpen: false },
        }),
      }),
    );
    expect(upsertLocation.mock.calls[0]?.[0]?.update?.sensorsJson).not.toBe(Prisma.DbNull);
    expect(broadcastMock).toHaveBeenCalledTimes(2);
  });

  it('enqueues webhooks asynchronously when BullMQ mode is active and aborts receipt tx if enqueue fails', async () => {
    const webhookSecret = 'async-webhook-secret-key-2026!';
    const encrypted = encryptionService.encryptSecret(
      JSON.stringify({ webhookSecret }),
      `${orgId}:GENERIC_WEBHOOK`,
    );
    const prisma = {
      resolveActiveWebhookIntegration: vi.fn().mockResolvedValue({
        id: cfgId,
        organizationId: orgId,
        status: 'ACTIVE',
        credentialsEncrypted: encrypted,
        provider: { code: 'GENERIC_WEBHOOK', integrationMode: 'GENERIC_WEBHOOK' },
      }),
      runInTenantTransaction: vi.fn(async (_org: string, fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          webhookReceipt: {
            create: vi.fn().mockResolvedValue({ id: 'rcpt-1' }),
          },
        };
        return fn(tx);
      }),
    } as unknown as PrismaService;

    const rawBody = Buffer.from(
      JSON.stringify({
        deviceIdentifier: 'HW-1',
        latitude: 19.076,
        longitude: 72.8777,
        recordedAt: '2026-12-09T05:10:00Z',
      }),
      'utf8',
    );
    const { createHmac } = await import('node:crypto');
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = `sha256=${createHmac('sha256', webhookSecret).update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), rawBody])).digest('hex')}`;

    const enqueueSuccess = {
      isAsyncIngestionEnabled: vi.fn().mockReturnValue(true),
      enqueueTelemetryBatch: vi.fn().mockResolvedValue({ jobId: 'job-stage1-1' }),
    } as unknown as TelemetryQueueService;

    const inlineProcessor = {
      processReadingsInTransaction: vi.fn(),
      emitPostCommitEffects: vi.fn(),
    } as unknown as TelemetryProcessorService;

    const asyncGpsService = new GpsService(
      prisma,
      encryptionService,
      {} as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      inlineProcessor,
      enqueueSuccess,
    );

    const queuedResult = await asyncGpsService.ingestWebhook({
      integrationConfigId: cfgId,
      rawBody,
      headers: { fleetosTimestamp: ts, fleetosSignature: sig, fleetosNonce: 'async-nonce-0001' },
    });

    expect(queuedResult.queued).toBe(1);
    expect(queuedResult.jobId).toBe('job-stage1-1');
    expect(inlineProcessor.processReadingsInTransaction).not.toHaveBeenCalled();

    // If BullMQ enqueue fails inside tenant transaction, error MUST propagate so PG rolls back webhookReceipt.
    const enqueueFailing = {
      isAsyncIngestionEnabled: vi.fn().mockReturnValue(true),
      enqueueTelemetryBatch: vi
        .fn()
        .mockRejectedValue(new ServiceUnavailableException('Queue unavailable')),
    } as unknown as TelemetryQueueService;

    const rollbackGpsService = new GpsService(
      prisma,
      encryptionService,
      {} as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      inlineProcessor,
      enqueueFailing,
    );

    await expect(
      rollbackGpsService.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody,
        headers: { fleetosTimestamp: ts, fleetosSignature: sig, fleetosNonce: 'async-nonce-0002' },
      }),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('rejects telemetry in TelemetryProcessorService when integrationConfig is PAUSED or organization is SUSPENDED', async () => {
    const processorPaused = new TelemetryProcessorService(
      {
        runInTenantTransaction: vi.fn((_o: string, fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            gpsDevice: {
              findFirst: vi
                .fn()
                .mockResolvedValueOnce({
                  id: 'dev-paused',
                  vehicleId: 'veh-1',
                  deviceIdentifier: 'HW-PAUSED',
                  isSimulated: false,
                  lastTelemetryAt: null,
                  integrationConfig: { status: 'PAUSED', organization: { status: 'ACTIVE' } },
                  vehicle: {
                    id: 'veh-1',
                    organizationId: orgId,
                    archivedAt: null,
                    status: VehicleStatus.ACTIVE,
                  },
                })
                .mockResolvedValueOnce({
                  id: 'dev-suspended',
                  vehicleId: 'veh-2',
                  deviceIdentifier: 'HW-SUSP',
                  isSimulated: false,
                  lastTelemetryAt: null,
                  integrationConfig: { status: 'ACTIVE', organization: { status: 'SUSPENDED' } },
                  vehicle: {
                    id: 'veh-2',
                    organizationId: orgId,
                    archivedAt: null,
                    status: VehicleStatus.ACTIVE,
                  },
                }),
            },
            telemetryEvent: { findUnique: vi.fn(), createMany: vi.fn() },
            vehicleLocation: { upsert: vi.fn() },
            integrationConfig: { update: vi.fn() },
          }),
        ),
      } as unknown as PrismaService,
      { evaluateTelemetryPoint: vi.fn().mockResolvedValue([]) } as unknown as GeofencesService,
      { createOrDeduplicate: vi.fn() } as unknown as AlertsService,
      { broadcastTelemetry: vi.fn() } as unknown as TelemetryGateway,
    );

    const out = await processorPaused.processReadings(orgId, cfgId, [
      {
        deviceIdentifier: 'HW-PAUSED',
        latitude: 19.076,
        longitude: 72.8777,
        recordedAt: '2026-12-09T05:15:00Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      },
      {
        deviceIdentifier: 'HW-SUSP',
        latitude: 19.076,
        longitude: 72.8777,
        recordedAt: '2026-12-09T05:16:00Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      },
    ]);
    expect(out.accepted).toBe(0);
    expect(out.rejected).toBe(2);
  });
});
