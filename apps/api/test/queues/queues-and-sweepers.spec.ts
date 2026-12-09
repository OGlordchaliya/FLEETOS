import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DeadLetterStatus as PrismaDeadLetterStatus, DeviceConnectionStatus as PrismaDeviceConnectionStatus } from '@prisma/client';
import {
  AlertPriority,
  AlertType,
  AuthContext,
  DeadLetterStatus,
  DeviceConnectionStatus,
  IngestProtocol,
  PermissionCode,
  Role,
  TelemetryDataSource,
} from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { getSecurityConfig } from '../../src/common/config/security.config';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { GpsAdapterRegistry } from '../../src/gps/adapters/gps-provider-adapter.interface';
import { GpsService } from '../../src/gps/gps.service';
import type { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { HealthService } from '../../src/health/health.service';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { MaintenanceSweeperWorker } from '../../src/queues/maintenance-sweeper.worker';
import {
  redactConnectionUrl,
  resolveQueueRuntimeConfig,
} from '../../src/queues/queue.config';
import {
  JOB_INGEST_BATCH,
  JOB_PURGE_EXPIRED_RECEIPTS,
  JOB_SWEEP_OFFLINE_DEVICES,
} from '../../src/queues/queue.constants';
import { RedisService } from '../../src/queues/redis.service';
import { TelemetryIngestWorker } from '../../src/queues/telemetry-ingest.worker';
import { TelemetryQueueService } from '../../src/queues/telemetry-queue.service';

describe('Phase D Stage 1 — Queues, Redis Config, Adapter Capabilities & Sweepers', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const cfgId = '22222222-2222-4222-8222-222222222222';
  const encryptionService = new EncryptionService(
    Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'),
  );

  it('validates queue runtime configuration, blocks invalid URLs, and redacts Redis credentials', () => {
    expect(redactConnectionUrl('redis://default:super-secret-pass@redis.internal:6379/0')).toBe(
      'redis://default:***@redis.internal:6379/0',
    );
    expect(redactConnectionUrl('not-a-uri')).toBe('[invalid-connection-url]');

    const prevDriver = process.env.QUEUE_DRIVER;
    const prevRedis = process.env.REDIS_URL;
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'test';
      process.env.QUEUE_DRIVER = 'bullmq';
      delete process.env.REDIS_URL;
      expect(() => resolveQueueRuntimeConfig()).toThrow(/REDIS_URL must be set/i);

      process.env.REDIS_URL = 'http://wrong-protocol:6379';
      expect(() => resolveQueueRuntimeConfig()).toThrow(/redis:\/\/ or rediss:\/\//i);

      process.env.REDIS_URL = 'rediss://fleet:s3cr3t@cache.example.com:6380/2';
      const parsedCfg = resolveQueueRuntimeConfig();
      expect(parsedCfg.driver).toBe('bullmq');
      expect(parsedCfg.workersEnabled).toBe(false);

      const redisService = new RedisService(parsedCfg);
      const opts = redisService.buildRedisOptions('test-role');
      expect(opts).toMatchObject({
        host: 'cache.example.com',
        port: 6380,
        username: 'fleet',
        db: 2,
        maxRetriesPerRequest: null,
      });
      expect(opts?.tls).toBeDefined();
    } finally {
      process.env.NODE_ENV = prevEnv;
      if (prevDriver === undefined) delete process.env.QUEUE_DRIVER;
      else process.env.QUEUE_DRIVER = prevDriver;
      if (prevRedis === undefined) delete process.env.REDIS_URL;
      else process.env.REDIS_URL = prevRedis;
    }
  });

  it('reports database and Redis queue readiness accurately in HealthService', async () => {
    const dbReadyPrisma = {
      isDatabaseReady: vi.fn().mockResolvedValue(true),
    } as unknown as PrismaService;

    const inlineHealth = new HealthService(
      dbReadyPrisma,
      new RedisService({
        driver: 'inline',
        redisUrl: null,
        concurrency: 4,
        offlineSweeperCron: '*/2 * * * *',
        webhookReceiptReaperCron: '*/15 * * * *',
        workersEnabled: false,
      }),
    );
    const inlineStatus = await inlineHealth.getReadiness();
    expect(inlineStatus.status).toBe('ready');
    expect(inlineStatus.queueDriver).toBe('inline');
    expect(inlineStatus.redis).toBe('not_configured');

    const degradedRedis = {
      getConfig: vi.fn().mockReturnValue({ driver: 'bullmq' }),
      ping: vi.fn().mockResolvedValue({
        configured: true,
        driver: 'bullmq',
        healthy: false,
        error: 'ECONNREFUSED',
      }),
    } as unknown as RedisService;
    const bullmqDegraded = new HealthService(dbReadyPrisma, degradedRedis);
    const degradedStatus = await bullmqDegraded.getReadiness();
    expect(degradedStatus.status).toBe('degraded');
    expect(degradedStatus.redis).toBe('disconnected');

    const healthyRedis = {
      getConfig: vi.fn().mockReturnValue({ driver: 'bullmq' }),
      ping: vi.fn().mockResolvedValue({
        configured: true,
        driver: 'bullmq',
        healthy: true,
        latencyMs: 2,
      }),
    } as unknown as RedisService;
    const bullmqReady = new HealthService(dbReadyPrisma, healthyRedis);
    const readyStatus = await bullmqReady.getReadiness();
    expect(readyStatus.status).toBe('ready');
    expect(readyStatus.redis).toBe('connected');
  });

  it('exposes modular adapter capabilities while rejecting unverified hardware providers', () => {
    const registry = new GpsAdapterRegistry();
    const caps = registry.listCapabilities();
    expect(caps).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          providerCode: 'SIMULATOR',
          supportedProtocols: [IngestProtocol.SIMULATOR],
          hardwareVerificationStatus: 'VERIFIED',
        }),
        expect.objectContaining({
          providerCode: 'GENERIC_WEBHOOK',
          supportedProtocols: [IngestProtocol.WEBHOOK],
          hardwareVerificationStatus: 'GENERIC_CONTRACT',
        }),
        expect.objectContaining({
          providerCode: 'THIRD_PARTY_WEBHOOK',
          supportedProtocols: [IngestProtocol.WEBHOOK],
          hardwareVerificationStatus: 'GENERIC_CONTRACT',
        }),
      ]),
    );
    expect(() => registry.get('SAMSARA')).toThrow(/Unsupported GPS provider adapter/i);
  });

  it('enforces tenant UUID validation and terminal dead-letter recording in TelemetryIngestWorker', async () => {
    const processReadings = vi.fn().mockResolvedValue({
      accepted: 1,
      duplicates: 0,
      rejected: 0,
      telemetry: [],
    });
    const recordDeadLetter = vi.fn().mockResolvedValue({ deadLetterId: 'dlq-1' });

    const worker = new TelemetryIngestWorker(
      new RedisService({
        driver: 'inline',
        redisUrl: null,
        concurrency: 2,
        offlineSweeperCron: '*/2 * * * *',
        webhookReceiptReaperCron: '*/15 * * * *',
        workersEnabled: false,
      }),
      { processReadings } as unknown as TelemetryProcessorService,
      { recordDeadLetter } as unknown as TelemetryQueueService,
    );

    const payload = {
      organizationId: orgId,
      integrationConfigId: cfgId,
      ingestProtocol: IngestProtocol.WEBHOOK,
      queuedAt: new Date().toISOString(),
      readings: [
        {
          deviceIdentifier: 'HW-1',
          latitude: 19.076,
          longitude: 72.8777,
          recordedAt: new Date().toISOString(),
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
        },
      ],
    };

    const res = await worker.handleJob({
      id: 'job-1',
      name: JOB_INGEST_BATCH,
      data: payload,
      attemptsMade: 1,
    });
    expect(res.accepted).toBe(1);
    expect(processReadings).toHaveBeenCalledWith(orgId, cfgId, payload.readings);

    await expect(
      worker.handleJob({
        id: 'job-bad-org',
        name: JOB_INGEST_BATCH,
        data: { ...payload, organizationId: 'not-a-uuid' },
        attemptsMade: 1,
      }),
    ).rejects.toThrow(/Malformed telemetry batch/i);

    await worker.handleTerminalFailure(
      { id: 'job-fail-1', name: JOB_INGEST_BATCH, data: payload, attemptsMade: 5 },
      new Error('DB transient timeout'),
    );
    expect(recordDeadLetter).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: orgId,
        integrationConfigId: cfgId,
        jobId: 'job-fail-1',
        errorMessage: 'DB transient timeout',
        attemptsMade: 5,
      }),
    );

    // Invalid tenant ID during failure recording must fail safely without invoking tenant tx.
    recordDeadLetter.mockClear();
    await worker.handleTerminalFailure(
      {
        id: 'job-corrupt',
        name: JOB_INGEST_BATCH,
        data: { ...payload, organizationId: 'bad-org' },
        attemptsMade: 1,
      },
      new Error('Corrupt job'),
    );
    expect(recordDeadLetter).not.toHaveBeenCalled();
  });

  it('persists and replays dead-letters strictly within tenant transactions', async () => {
    const auth: AuthContext = {
      userId: '33333333-3333-4333-8333-333333333333',
      sessionId: '44444444-4444-4444-8444-444444444444',
      organizationId: orgId,
      email: 'admin@acme.com',
      role: Role.ORG_ADMIN,
      permissions: [PermissionCode.INTEGRATIONS_MANAGE],
      isPlatformSuperAdmin: false,
    };

    const updateDlq = vi.fn().mockResolvedValue({});
    const tx = {
      telemetryDeadLetter: {
        findFirst: vi
          .fn()
          .mockResolvedValueOnce({
            id: '55555555-5555-4555-8555-555555555555',
            organizationId: orgId,
            integrationConfigId: cfgId,
            ingestProtocol: 'WEBHOOK',
            status: PrismaDeadLetterStatus.PENDING,
            payloadJson: {
              integrationConfigId: cfgId,
              ingestProtocol: 'WEBHOOK',
              readings: [
                {
                  deviceIdentifier: 'HW-1',
                  latitude: 19.076,
                  longitude: 72.8777,
                  recordedAt: '2026-12-09T04:00:00Z',
                  dataSource: TelemetryDataSource.WEBHOOK,
                  isSimulated: false,
                },
              ],
            },
          })
          .mockResolvedValueOnce({
            id: '55555555-5555-4555-8555-555555555555',
            status: PrismaDeadLetterStatus.REQUEUED,
          })
          .mockResolvedValueOnce(null),
        update: updateDlq,
      },
    };
    const prisma = {
      runInTenantTransaction: vi.fn((_org: string, fn: (t: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    } as unknown as PrismaService;
    const processor = {
      processReadingsInTransaction: vi.fn().mockResolvedValue({
        accepted: 1,
        duplicates: 0,
        rejected: 0,
        telemetry: [],
      }),
      emitPostCommitEffects: vi.fn().mockResolvedValue(undefined),
    } as unknown as TelemetryProcessorService;

    const gpsService = new GpsService(
      prisma,
      encryptionService,
      {} as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      processor,
      new TelemetryQueueService(
        prisma,
        { record: vi.fn() } as unknown as AuditService,
        new RedisService({
          driver: 'inline',
          redisUrl: null,
          concurrency: 2,
          offlineSweeperCron: '*/2 * * * *',
          webhookReceiptReaperCron: '*/15 * * * *',
          workersEnabled: false,
        }),
      ),
    );

    const replay = await gpsService.replayDeadLetter(
      auth,
      '55555555-5555-4555-8555-555555555555',
    );
    expect(replay.status).toBe(DeadLetterStatus.REQUEUED);
    expect(replay.outcome?.accepted).toBe(1);
    expect(updateDlq).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: PrismaDeadLetterStatus.REQUEUED }),
      }),
    );

    await expect(
      gpsService.replayDeadLetter(auth, '55555555-5555-4555-8555-555555555555'),
    ).rejects.toThrow(BadRequestException);

    await expect(
      gpsService.replayDeadLetter(auth, '99999999-9999-4999-8999-999999999999'),
    ).rejects.toThrow(NotFoundException);
  });

  it('transitions STALE/OFFLINE devices with deduplicated post-commit alerts and purges expired webhook receipts per tenant', async () => {
    const now = new Date('2026-12-09T06:00:00Z');
    const orgA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const devUpdate = vi.fn().mockResolvedValue({});
    const vlocUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const receiptDeleteMany = vi
      .fn()
      .mockResolvedValueOnce({ count: 2 })
      .mockResolvedValue({ count: 0 });
    const createOrDeduplicate = vi.fn().mockResolvedValue({ id: 'alert-off-1', deduplicated: false });

    const tx = {
      gpsDevice: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'dev-stale',
            vehicleId: 'veh-stale',
            deviceIdentifier: 'DEV-STALE',
            connectionStatus: PrismaDeviceConnectionStatus.ONLINE,
            lastTelemetryAt: new Date(now.getTime() - 10 * 60_000), // 10 min ago -> STALE
            vehicle: { registrationNumber: 'MH12-STALE' },
          },
          {
            id: 'dev-offline',
            vehicleId: 'veh-offline',
            deviceIdentifier: 'DEV-OFFLINE',
            connectionStatus: PrismaDeviceConnectionStatus.STALE,
            lastTelemetryAt: new Date(now.getTime() - 45 * 60_000), // 45 min ago -> OFFLINE
            vehicle: { registrationNumber: 'MH12-OFFLINE' },
          },
        ]),
        update: devUpdate,
      },
      vehicleLocation: {
        updateMany: vlocUpdateMany,
      },
      webhookReceipt: {
        findMany: vi
          .fn()
          .mockResolvedValueOnce([{ id: 'rcpt-exp-1' }, { id: 'rcpt-exp-2' }]),
        deleteMany: receiptDeleteMany,
      },
    };

    const prisma = {
      listActiveOrganizationIdsBatch: vi.fn().mockResolvedValueOnce([orgA]).mockResolvedValueOnce([orgA]),
      runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    } as unknown as PrismaService;

    const sweeper = new MaintenanceSweeperWorker(
      new RedisService({
        driver: 'inline',
        redisUrl: null,
        concurrency: 2,
        offlineSweeperCron: '*/2 * * * *',
        webhookReceiptReaperCron: '*/15 * * * *',
        workersEnabled: false,
      }),
      prisma,
      { createOrDeduplicate } as unknown as AlertsService,
      { record: vi.fn() } as unknown as AuditService,
    );

    const sweepRes = await sweeper.sweepOfflineDevices(now);
    expect(sweepRes).toEqual({
      organizationsScanned: 1,
      markedStale: 1,
      markedOffline: 1,
      alertsRaised: 1,
      alertsDeduplicated: 0,
    });
    expect(devUpdate).toHaveBeenCalledTimes(2);
    expect(vlocUpdateMany).toHaveBeenCalledTimes(2);
    expect(createOrDeduplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: orgA,
        vehicleId: 'veh-offline',
        type: AlertType.DEVICE_OFFLINE,
        priority: AlertPriority.MEDIUM,
        dedupKey: 'device-offline:dev-offline',
      }),
    );

    const purgeRes = await sweeper.purgeExpiredWebhookReceipts(now, 500);
    expect(purgeRes).toEqual({
      organizationsScanned: 1,
      deletedReceipts: 2,
    });
    expect(receiptDeleteMany).toHaveBeenCalledWith({
      where: {
        organizationId: orgA,
        id: { in: ['rcpt-exp-1', 'rcpt-exp-2'] },
      },
    });
    expect(DeviceConnectionStatus.OFFLINE).toBe('OFFLINE');
    expect(JOB_SWEEP_OFFLINE_DEVICES).toBe('sweep-offline-devices');
    expect(JOB_PURGE_EXPIRED_RECEIPTS).toBe('purge-expired-webhook-receipts');

    // Verify getSecurityConfig exports resolved queue metadata safely.
    const sec = getSecurityConfig();
    expect(['inline', 'bullmq']).toContain(sec.queue.driver);
  });
});
