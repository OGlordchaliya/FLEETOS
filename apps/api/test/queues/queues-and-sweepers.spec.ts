import { EventEmitter } from 'node:events';
import {
  BadRequestException,
  type ExecutionContext,
  ForbiddenException,
  NotFoundException,
  ParseEnumPipe,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  DeadLetterStatus as PrismaDeadLetterStatus,
  DeviceConnectionStatus as PrismaDeviceConnectionStatus,
} from '@prisma/client';
import {
  AlertPriority,
  AlertType,
  AuthContext,
  DeadLetterStatus,
  DeviceConnectionStatus,
  getPermissionsForRole,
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
import { GpsController } from '../../src/gps/gps.controller';
import { GpsService } from '../../src/gps/gps.service';
import type { SpatialQueryService } from '../../src/gps/spatial-query.service';
import type { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { HealthService } from '../../src/health/health.service';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { MaintenanceSweeperWorker } from '../../src/queues/maintenance-sweeper.worker';
import {
  closeBullMqResourceSafely,
  redactConnectionUrl,
  resolveQueueRuntimeConfig,
  sanitizeConnectionErrorMessage,
} from '../../src/queues/queue.config';
import {
  JOB_INGEST_BATCH,
  JOB_PURGE_EXPIRED_RECEIPTS,
  JOB_SWEEP_OFFLINE_DEVICES,
} from '../../src/queues/queue.constants';
import { RedisIoAdapter } from '../../src/queues/redis-io.adapter';
import { RedisService } from '../../src/queues/redis.service';
import { TelemetryIngestWorker } from '../../src/queues/telemetry-ingest.worker';
import { TelemetryQueueService } from '../../src/queues/telemetry-queue.service';
import { REQUIRED_PERMISSIONS_KEY } from '../../src/security/decorators/permissions.decorator';
import { PermissionsGuard } from '../../src/security/guards/permissions.guard';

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
    expect(inlineStatus.workers.status).toBe('disabled');
    expect(inlineStatus.workers.deploymentMode).toBe('inline');

    const degradedRedis = {
      getConfig: vi.fn().mockReturnValue({ driver: 'bullmq', workersEnabled: true }),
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
    expect(degradedStatus.workers.status).toBe('unavailable');

    const healthyRedisWithDisabledWorkers = {
      getConfig: vi.fn().mockReturnValue({ driver: 'bullmq', workersEnabled: false }),
      ping: vi.fn().mockResolvedValue({
        configured: true,
        driver: 'bullmq',
        healthy: true,
        latencyMs: 2,
      }),
    } as unknown as RedisService;
    const apiOnlyReady = new HealthService(dbReadyPrisma, healthyRedisWithDisabledWorkers);
    const apiOnlyStatus = await apiOnlyReady.getReadiness();
    expect(apiOnlyStatus.status).toBe('ready');
    expect(apiOnlyStatus.redis).toBe('connected');
    expect(apiOnlyStatus.workers.status).toBe('disabled');
    expect(apiOnlyStatus.workers.deploymentMode).toBe('api_only');

    // Enabling workers in config without healthy running worker instances MUST stay degraded!
    const healthyRedisWithEnabledWorkers = {
      getConfig: vi.fn().mockReturnValue({ driver: 'bullmq', workersEnabled: true }),
      ping: vi.fn().mockResolvedValue({
        configured: true,
        driver: 'bullmq',
        healthy: true,
        latencyMs: 2,
      }),
    } as unknown as RedisService;
    const missingWorkersStatus = await new HealthService(
      dbReadyPrisma,
      healthyRedisWithEnabledWorkers,
    ).getReadiness();
    expect(missingWorkersStatus.status).toBe('degraded');
    expect(missingWorkersStatus.workers.status).toBe('unavailable');

    // When both workers track live initialization failure via WorkerHealthTracker, status stays unavailable + sanitized
    const failedIngestWorker = new TelemetryIngestWorker(
      healthyRedisWithEnabledWorkers,
      {} as TelemetryProcessorService,
      {} as TelemetryQueueService,
    );
    (healthyRedisWithEnabledWorkers as unknown as { buildRedisOptions?: unknown }).buildRedisOptions =
      vi.fn().mockReturnValue(null);
    failedIngestWorker.onModuleInit();
    expect(failedIngestWorker.getHealthStatus(true)).toMatchObject({
      status: 'unavailable',
      initialized: false,
      running: false,
    });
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

  it('persists and atomically replays dead-letters while blocking concurrent duplicates and rolling back failed queue enqueues', async () => {
    const auth: AuthContext = {
      userId: '33333333-3333-4333-8333-333333333333',
      sessionId: '44444444-4444-4444-8444-444444444444',
      organizationId: orgId,
      email: 'admin@acme.com',
      role: Role.ORG_ADMIN,
      permissions: [PermissionCode.INTEGRATIONS_MANAGE],
      isPlatformSuperAdmin: false,
    };

    const dlqId = '55555555-5555-4555-8555-555555555555';
    const unknownDlqId = '99999999-9999-4999-8999-999999999999';
    const baseRecord = {
      id: dlqId,
      organizationId: orgId,
      integrationConfigId: cfgId,
      ingestProtocol: 'WEBHOOK',
      status: PrismaDeadLetterStatus.PENDING as PrismaDeadLetterStatus,
      requeuedAt: null as Date | null,
      resolvedById: null as string | null,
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
    };

    let persistedRecord = { ...baseRecord };
    let queueShouldFail = false;

    const enqueueTelemetryBatch = vi.fn(async () => {
      if (queueShouldFail) {
        throw new ServiceUnavailableException('Queue down');
      }
      return { jobId: 'replayed-job-1' };
    });

    let rowLockTail: Promise<unknown> = Promise.resolve();
    const prisma = {
      runInTenantTransaction: vi.fn((_org: string, fn: (t: unknown) => Promise<unknown>) => {
        // Model PostgreSQL row-lock serialization on concurrent UPDATE ... WHERE status = 'PENDING'
        const runTx = async () => {
          let staged = { ...persistedRecord };
          const tx = {
            telemetryDeadLetter: {
              updateMany: vi.fn(
                async ({
                  where,
                  data,
                }: {
                  where: { id: string; organizationId: string; status: PrismaDeadLetterStatus };
                  data: { status: PrismaDeadLetterStatus; requeuedAt: Date; resolvedById: string };
                }) => {
                  if (
                    staged.id === where.id &&
                    staged.organizationId === where.organizationId &&
                    staged.status === where.status
                  ) {
                    staged = { ...staged, ...data };
                    return { count: 1 };
                  }
                  return { count: 0 };
                },
              ),
              findFirst: vi.fn(
                async ({ where }: { where: { id: string; organizationId: string } }) => {
                  if (staged.id === where.id && staged.organizationId === where.organizationId) {
                    return staged;
                  }
                  return null;
                },
              ),
            },
          };
          const out = await fn(tx);
          persistedRecord = staged;
          return out;
        };

        const resultPromise = rowLockTail.then(runTx, runTx);
        rowLockTail = resultPromise.catch(() => undefined);
        return resultPromise;
      }),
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

    const asyncQueueService = {
      isAsyncIngestionEnabled: vi.fn().mockReturnValue(true),
      enqueueTelemetryBatch,
    } as unknown as TelemetryQueueService;

    const gpsService = new GpsService(
      prisma,
      encryptionService,
      {} as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      processor,
      asyncQueueService,
    );

    // 1. If BullMQ enqueue fails inside TX, status MUST roll back to PENDING (preserving replay eligibility)
    queueShouldFail = true;
    await expect(gpsService.replayDeadLetter(auth, dlqId)).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(persistedRecord.status).toBe(PrismaDeadLetterStatus.PENDING);
    expect(persistedRecord.requeuedAt).toBeNull();

    // 2. Concurrent replay calls: first succeeds once, second sees REQUEUED and rejects
    queueShouldFail = false;
    enqueueTelemetryBatch.mockClear();
    const [r1, r2] = await Promise.allSettled([
      gpsService.replayDeadLetter(auth, dlqId),
      gpsService.replayDeadLetter(auth, dlqId),
    ]);
    const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
    const rejected = [r1, r2].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(enqueueTelemetryBatch).toHaveBeenCalledTimes(1);
    if (rejected[0]?.status === 'rejected') {
      expect(rejected[0].reason).toBeInstanceOf(BadRequestException);
    }

    // 3. Unknown ID throws NotFoundException
    await expect(gpsService.replayDeadLetter(auth, unknownDlqId)).rejects.toThrow(NotFoundException);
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
      tx,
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

  it('ST1-02: enforces queue status RBAC across all roles and hides global counts from tenant callers', async () => {
    const handler = GpsController.prototype.getQueueStatus;
    const requiredPermissions = Reflect.getMetadata(
      REQUIRED_PERMISSIONS_KEY,
      handler,
    ) as PermissionCode[];
    const reflector = {
      getAllAndOverride: vi
        .fn()
        .mockImplementation((key: string) =>
          key === REQUIRED_PERMISSIONS_KEY ? requiredPermissions : false,
        ),
    } as unknown as Reflector;
    const permissionsGuard = new PermissionsGuard(reflector);

    const deniedRoles: Role[] = [
      Role.OPERATIONS_MANAGER,
      Role.DISPATCHER,
      Role.MAINTENANCE_MANAGER,
      Role.DRIVER,
      Role.ACCOUNTANT,
      Role.VIEWER,
    ];
    for (const role of deniedRoles) {
      const ctx = {
        getHandler: () => handler,
        getClass: () => GpsController,
        switchToHttp: () => ({
          getRequest: () => ({
            auth: {
              userId: 'u-1',
              sessionId: 's-1',
              organizationId: orgId,
              email: 'user@acme.com',
              role,
              permissions: getPermissionsForRole(role),
              isPlatformSuperAdmin: false,
            },
          }),
        }),
      } as unknown as ExecutionContext;
      expect(() => permissionsGuard.canActivate(ctx)).toThrow(ForbiddenException);
    }

    const prisma = {
      runInTenantTransaction: vi.fn(async (_o: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          telemetryDeadLetter: {
            count: vi
              .fn()
              .mockResolvedValueOnce(3)
              .mockResolvedValueOnce(1)
              .mockResolvedValueOnce(0)
              .mockResolvedValueOnce(3)
              .mockResolvedValueOnce(1)
              .mockResolvedValueOnce(0),
          },
        }),
      ),
    } as unknown as PrismaService;
    const redisService = {
      getConfig: vi.fn().mockReturnValue({ driver: 'bullmq', workersEnabled: true }),
      ping: vi.fn().mockResolvedValue({ configured: true, driver: 'bullmq', healthy: true }),
      isConfigured: vi.fn().mockReturnValue(true),
      buildRedisOptions: vi.fn(),
    } as unknown as RedisService;

    const queueService = new TelemetryQueueService(
      prisma,
      { record: vi.fn() } as unknown as AuditService,
      redisService,
    );
    (queueService as unknown as { ensureQueuesInitialized: unknown }).ensureQueuesInitialized =
      vi.fn().mockReturnValue({
        ingestQueue: { getJobCounts: vi.fn().mockResolvedValue({ active: 5, waiting: 12 }) },
        dlqQueue: { getJobCounts: vi.fn().mockResolvedValue({ waiting: 2 }) },
        sweeperQueue: { getJobCounts: vi.fn().mockResolvedValue({ delayed: 1 }) },
      });

    const gpsService = new GpsService(
      prisma,
      encryptionService,
      {} as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      {} as TelemetryProcessorService,
      queueService,
    );
    const liveController = new GpsController(gpsService, {} as SpatialQueryService);

    for (const tenantRole of [Role.FLEET_MANAGER, Role.ORG_ADMIN, Role.ORG_OWNER]) {
      const tenantAuth: AuthContext = {
        userId: 'u-tenant',
        sessionId: 's-tenant',
        organizationId: orgId,
        email: 'tenant@acme.com',
        role: tenantRole,
        permissions: getPermissionsForRole(tenantRole),
        isPlatformSuperAdmin: false,
      };
      const ctx = {
        getHandler: () => handler,
        getClass: () => GpsController,
        switchToHttp: () => ({ getRequest: () => ({ auth: tenantAuth }) }),
      } as unknown as ExecutionContext;
      expect(permissionsGuard.canActivate(ctx)).toBe(true);

      const snapshot = await liveController.getQueueStatus(tenantAuth);
      expect(snapshot.scope).toBe('tenant');
      expect(snapshot.organizationId).toBe(orgId);
      expect(snapshot.ingestCounts).toBeUndefined();
      expect(snapshot.dlqCounts).toBeUndefined();
      expect(snapshot.sweeperCounts).toBeUndefined();
    }

    const superAuth: AuthContext = {
      userId: 'u-super',
      sessionId: 's-super',
      organizationId: orgId,
      email: 'root@fleetos.local',
      role: Role.PLATFORM_SUPER_ADMIN,
      permissions: getPermissionsForRole(Role.PLATFORM_SUPER_ADMIN),
      isPlatformSuperAdmin: true,
    };
    const superSnapshot = await liveController.getQueueStatus(superAuth);
    expect(superSnapshot.scope).toBe('platform');
    expect(superSnapshot.ingestCounts).toEqual({ active: 5, waiting: 12 });
    expect(superSnapshot.dlqCounts).toEqual({ waiting: 2 });
    expect(superSnapshot.sweeperCounts).toEqual({ delayed: 1 });
  });

  it('ST1-03: validates dead-letter status enum via ParseEnumPipe and TelemetryQueueService.listDeadLetters', async () => {
    const rawPipe = new ParseEnumPipe(DeadLetterStatus, { optional: true });
    const pipe = rawPipe as unknown as {
      transform: (value: unknown, metadata: { type: 'query'; data: string }) => Promise<unknown>;
    };
    const meta = { type: 'query' as const, data: 'status' };
    expect(await pipe.transform(undefined, meta)).toBeUndefined();
    expect(await pipe.transform('PENDING', meta)).toBe(DeadLetterStatus.PENDING);
    await expect(pipe.transform('BOGUS_STATUS', meta)).rejects.toThrow(BadRequestException);
    await expect(pipe.transform('', meta)).rejects.toThrow(BadRequestException);

    const queueService = new TelemetryQueueService(
      { runInTenantTransaction: vi.fn() } as unknown as PrismaService,
      { record: vi.fn() } as unknown as AuditService,
      new RedisService({
        driver: 'inline',
        redisUrl: null,
        concurrency: 2,
        offlineSweeperCron: '*/2 * * * *',
        webhookReceiptReaperCron: '*/15 * * * *',
        workersEnabled: false,
      }),
    );
    const auth: AuthContext = {
      userId: 'u-1',
      sessionId: 's-1',
      organizationId: orgId,
      email: 'fm@acme.com',
      role: Role.FLEET_MANAGER,
      permissions: [PermissionCode.INTEGRATIONS_READ],
      isPlatformSuperAdmin: false,
    };
    await expect(
      queueService.listDeadLetters(auth, 'INVALID' as unknown as DeadLetterStatus),
    ).rejects.toThrow(BadRequestException);
  });

  it('ST1-04: drains async terminal failures on worker shutdown, sanitizes Redis errors, and falls back reliably on WS adapter failure', async () => {
    // 1. Credential sanitization
    const sanitized = sanitizeConnectionErrorMessage(
      new Error(
        'connect ECONNREFUSED redis://default:topSecretPass@10.0.0.5:6379/0 AUTH myOtherSecret password=leakme',
      ),
    );
    expect(sanitized).not.toContain('topSecretPass');
    expect(sanitized).not.toContain('myOtherSecret');
    expect(sanitized).not.toContain('leakme');
    expect(sanitized).toContain('redis://default:***@10.0.0.5:6379/0');
    expect(sanitized).toContain('ECONNREFUSED');

    // 2. Worker graceful shutdown drains in-flight async DLQ promises (including rejected ones)
    let resolveDlq!: () => void;
    let dlqCompleted = false;
    const recordDeadLetter = vi.fn().mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveDlq = () => {
            dlqCompleted = true;
            resolve();
          };
        }),
    );
    const worker = new TelemetryIngestWorker(
      new RedisService({
        driver: 'inline',
        redisUrl: null,
        concurrency: 2,
        offlineSweeperCron: '*/2 * * * *',
        webhookReceiptReaperCron: '*/15 * * * *',
        workersEnabled: false,
      }),
      { processReadings: vi.fn() } as unknown as TelemetryProcessorService,
      { recordDeadLetter } as unknown as TelemetryQueueService,
    );

    worker.onWorkerFailed(
      {
        id: 'job-drain-1',
        name: JOB_INGEST_BATCH,
        data: {
          organizationId: orgId,
          integrationConfigId: cfgId,
          ingestProtocol: IngestProtocol.WEBHOOK,
          queuedAt: new Date().toISOString(),
          readings: [],
        },
        attemptsMade: 5,
        opts: { attempts: 5 },
      },
      new Error('Fatal redis://admin:s3cr3t@redis.internal:6379/0'),
    );

    expect(worker.getPendingTerminalFailureCount()).toBe(1);
    const shutdownPromise = worker.onModuleDestroy();
    await new Promise((r) => setTimeout(r, 20));
    expect(dlqCompleted).toBe(false);
    resolveDlq();
    await shutdownPromise;
    expect(dlqCompleted).toBe(true);
    expect(worker.getPendingTerminalFailureCount()).toBe(0);
    expect(recordDeadLetter).toHaveBeenCalledWith(
      expect.objectContaining({
        errorMessage: expect.stringContaining('redis://admin:***@redis.internal:6379/0'),
      }),
    );

    // Rejected recordDeadLetter must still settle and drain safely on shutdown
    const rejectingWorker = new TelemetryIngestWorker(
      new RedisService({
        driver: 'inline',
        redisUrl: null,
        concurrency: 1,
        offlineSweeperCron: '*/2 * * * *',
        webhookReceiptReaperCron: '*/15 * * * *',
        workersEnabled: false,
      }),
      { processReadings: vi.fn() } as unknown as TelemetryProcessorService,
      {
        recordDeadLetter: vi.fn().mockRejectedValue(new Error('DB down during shutdown')),
      } as unknown as TelemetryQueueService,
    );
    rejectingWorker.onWorkerFailed(
      {
        id: 'job-drain-err',
        name: JOB_INGEST_BATCH,
        data: {
          organizationId: orgId,
          integrationConfigId: cfgId,
          ingestProtocol: IngestProtocol.WEBHOOK,
          queuedAt: new Date().toISOString(),
          readings: [],
        },
        attemptsMade: 5,
        opts: { attempts: 5 },
      },
      new Error('Worker crash'),
    );
    await expect(rejectingWorker.onModuleDestroy()).resolves.toBeUndefined();
    expect(rejectingWorker.getPendingTerminalFailureCount()).toBe(0);

    // 3. Socket.IO RedisIoAdapter falls back cleanly when Redis refuses connection and retries cleanly
    const failingRedisService = new RedisService({
      driver: 'bullmq',
      redisUrl: 'redis://default:hiddenSecret@127.0.0.1:1/0',
      concurrency: 2,
      offlineSweeperCron: '*/2 * * * *',
      webhookReceiptReaperCron: '*/15 * * * *',
      workersEnabled: false,
    });
    const fakePub = {
      status: 'wait',
      connect: vi.fn().mockRejectedValue(new Error('ECONNREFUSED redis://default:hiddenSecret@127.0.0.1:1/0')),
      disconnect: vi.fn(),
      quit: vi.fn(),
    };
    const fakeSub = {
      status: 'wait',
      connect: vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
      disconnect: vi.fn(),
      quit: vi.fn(),
    };
    vi.spyOn(failingRedisService, 'createClient')
      .mockReturnValueOnce(fakePub as never)
      .mockReturnValueOnce(fakeSub as never);

    const adapter = new RedisIoAdapter({} as never, failingRedisService);
    const connected = await adapter.connectToRedis({
      maxAttempts: 1,
      connectTimeoutMs: 500,
      scheduleBackgroundRecovery: false,
    });
    expect(connected).toBe(false);
    expect(adapter.getStatus()).toMatchObject({
      configured: true,
      connected: false,
      mode: 'memory-fallback',
    });
    expect(adapter.getStatus().lastError).not.toContain('hiddenSecret');
    expect(fakePub.disconnect).toHaveBeenCalledWith(false);
    expect(fakeSub.disconnect).toHaveBeenCalledWith(false);

    // Retrying connectToRedis recovers cleanly to 'redis' mode and upgrades tracked Socket.IO servers
    const okClient = {
      status: 'ready',
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn(),
      quit: vi.fn().mockResolvedValue('OK'),
      duplicate: vi.fn(),
    };
    const retryPub = { ...okClient };
    const retrySub = { ...okClient };
    const addAllSpy = vi.fn();
    const adapterSpy = vi.fn();
    const trackedServer = {
      adapter: adapterSpy,
      _nsps: new Map([
        [
          '/telemetry',
          {
            sockets: new Map([['sock-1', { id: 'sock-1', rooms: new Set(['sock-1', `org:${orgId}`]) }]]),
            adapter: { addAll: addAllSpy },
          },
        ],
      ]),
    };
    (adapter as unknown as { createdServers: Set<unknown> }).createdServers.add(trackedServer);

    vi.spyOn(failingRedisService, 'createClient')
      .mockReturnValueOnce({
        status: 'wait',
        connect: vi.fn().mockRejectedValueOnce(new Error('Transient boot dial failure')),
        disconnect: vi.fn(),
        quit: vi.fn(),
      } as never)
      .mockReturnValueOnce({
        status: 'wait',
        connect: vi.fn().mockRejectedValueOnce(new Error('Transient boot dial failure')),
        disconnect: vi.fn(),
        quit: vi.fn(),
      } as never)
      .mockReturnValueOnce(retryPub as never)
      .mockReturnValueOnce(retrySub as never);

    const recovered = await adapter.connectToRedis({
      maxAttempts: 2,
      retryDelayMs: 5,
      connectTimeoutMs: 500,
      scheduleBackgroundRecovery: false,
    });
    expect(recovered).toBe(true);
    expect(adapter.getStatus()).toMatchObject({
      configured: true,
      connected: true,
      mode: 'redis',
      lastError: null,
    });
    expect(adapterSpy).toHaveBeenCalledTimes(1);
    expect(addAllSpy).toHaveBeenCalledWith('sock-1', new Set(['sock-1', `org:${orgId}`]));

    await adapter.closeRedisClients();
    await failingRedisService.onModuleDestroy();
  });

  it('ST1-05: passes caller tenant tx into AlertsService and prevents orphaned OFFLINE state when alert creation fails', async () => {
    const now = new Date('2026-12-09T06:00:00Z');
    const orgA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    let persistedStatus: PrismaDeviceConnectionStatus = PrismaDeviceConnectionStatus.STALE;

    const prisma = {
      listActiveOrganizationIdsBatch: vi.fn().mockResolvedValueOnce([orgA]),
      runInTenantTransaction: vi.fn(async (_o: string, fn: (tx: unknown) => Promise<unknown>) => {
        let stagedStatus = persistedStatus;
        const tx = {
          gpsDevice: {
            findMany: vi.fn().mockResolvedValue(
              stagedStatus === PrismaDeviceConnectionStatus.STALE
                ? [
                    {
                      id: 'dev-retry-1',
                      vehicleId: 'veh-retry-1',
                      deviceIdentifier: 'DEV-RETRY-1',
                      connectionStatus: stagedStatus,
                      lastTelemetryAt: new Date(now.getTime() - 45 * 60_000),
                      vehicle: { registrationNumber: 'MH12-RETRY' },
                    },
                  ]
                : [],
            ),
            update: vi.fn(async ({ data }: { data: { connectionStatus: PrismaDeviceConnectionStatus } }) => {
              stagedStatus = data.connectionStatus;
              return {};
            }),
          },
          vehicleLocation: {
            updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          },
          alert: {
            findFirst: vi.fn().mockResolvedValue(null),
            create: vi.fn().mockResolvedValue({ id: 'alert-atomic-1' }),
          },
        };
        const out = await fn(tx);
        persistedStatus = stagedStatus;
        return out;
      }),
    } as unknown as PrismaService;

    const alertsService = new AlertsService(prisma, { record: vi.fn() } as unknown as AuditService);
    const spyCreate = vi
      .spyOn(alertsService, 'createOrDeduplicate')
      .mockRejectedValueOnce(new Error('Simulated transient alert failure'));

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
      alertsService,
      { record: vi.fn() } as unknown as AuditService,
    );

    // First sweep fails in createOrDeduplicate -> device MUST roll back and remain STALE
    await expect(sweeper.sweepOfflineDevices(now, [orgA])).rejects.toThrow(
      'Simulated transient alert failure',
    );
    expect(persistedStatus).toBe(PrismaDeviceConnectionStatus.STALE);

    // Next sweep retries with real AlertsService -> succeeds atomically (OFFLINE + alert raised)
    spyCreate.mockRestore();
    const retryRes = await sweeper.sweepOfflineDevices(now, [orgA]);
    expect(retryRes).toEqual({
      organizationsScanned: 1,
      markedStale: 0,
      markedOffline: 1,
      alertsRaised: 1,
      alertsDeduplicated: 0,
    });
    expect(persistedStatus).toBe(PrismaDeviceConnectionStatus.OFFLINE);
  });

  it('prevents unhandledRejection if waitUntilReady rejects after enqueue readiness timeout', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    const delayedReject = new Promise<void>((_, reject) => {
      const t = setTimeout(() => reject(new Error('Late Redis waitUntilReady rejection after close')), 1_150);
      t.unref?.();
    });

    const redisService = new RedisService({
      driver: 'bullmq',
      redisUrl: 'redis://127.0.0.1:6379/0',
      concurrency: 1,
      offlineSweeperCron: '*/2 * * * *',
      webhookReceiptReaperCron: '*/15 * * * *',
      workersEnabled: false,
    });
    const queueService = new TelemetryQueueService(
      {} as PrismaService,
      { record: vi.fn() } as unknown as AuditService,
      redisService,
    );

    const fakeIngestQueue = {
      waitUntilReady: vi.fn().mockReturnValue(delayedReject),
      add: vi.fn(),
      close: vi.fn().mockResolvedValue(undefined),
    };
    (queueService as unknown as { ingestQueue: unknown }).ingestQueue = fakeIngestQueue;

    try {
      await expect(
        queueService.enqueueTelemetryBatch({
          organizationId: orgId,
          integrationConfigId: cfgId,
          ingestProtocol: IngestProtocol.WEBHOOK,
          queuedAt: new Date().toISOString(),
          readings: [
            {
              deviceIdentifier: 'RACE-DEV-1',
              latitude: 19.076,
              longitude: 72.8777,
              recordedAt: new Date().toISOString(),
              dataSource: TelemetryDataSource.WEBHOOK,
              isSimulated: false,
            },
          ],
        }),
      ).rejects.toThrow(ServiceUnavailableException);

      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await queueService.onModuleDestroy();
      await redisService.onModuleDestroy();
    }
  });

  it('prevents unhandledRejection and uncaughtException when closing BullMQ Queue & Worker across reconnect boundary on unreachable Redis', { timeout: 15_000 }, async () => {
    const unhandled: unknown[] = [];
    const uncaught: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    const onUncaught = (err: unknown) => {
      uncaught.push(err);
    };
    process.on('unhandledRejection', onUnhandled);
    process.on('uncaughtException', onUncaught);

    try {
      // Exercises the exact ~1000ms enqueue readiness timeout vs ioredis retryStrategy(1)=1000ms race on closed port 6399
      for (const extraDelayMs of [0, 5]) {
        const downRedis = new RedisService({
          driver: 'bullmq',
          redisUrl: 'redis://127.0.0.1:6399/0',
          concurrency: 1,
          offlineSweeperCron: '*/2 * * * *',
          webhookReceiptReaperCron: '*/15 * * * *',
          workersEnabled: true,
        });
        const queueService = new TelemetryQueueService(
          {} as PrismaService,
          { record: vi.fn() } as unknown as AuditService,
          downRedis,
        );
        const worker = new TelemetryIngestWorker(
          downRedis,
          { processReadings: vi.fn() } as unknown as TelemetryProcessorService,
          queueService,
        );
        worker.onModuleInit();

        await expect(
          queueService.enqueueTelemetryBatch({
            organizationId: orgId,
            integrationConfigId: cfgId,
            ingestProtocol: IngestProtocol.WEBHOOK,
            queuedAt: new Date().toISOString(),
            readings: [
              {
                deviceIdentifier: 'CLOSE-RACE-DEV',
                latitude: 19.076,
                longitude: 72.8777,
                recordedAt: new Date().toISOString(),
                dataSource: TelemetryDataSource.WEBHOOK,
                isSimulated: false,
              },
            ],
          }),
        ).rejects.toThrow(ServiceUnavailableException);

        if (extraDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, extraDelayMs));
        }

        await worker.onModuleDestroy();
        await queueService.onModuleDestroy();
        // Repeated idempotent shutdown calls must never throw or leak error listeners
        await worker.onModuleDestroy();
        await queueService.onModuleDestroy();
        await downRedis.onModuleDestroy();
      }

      // Verify closeBullMqResourceSafely restores removeAllListeners and keeps listener count bounded on repeated close calls
      const fakeConn = new EventEmitter() as EventEmitter & {
        initializing?: Promise<unknown>;
        _client?: EventEmitter;
      };
      const fakeClient = new EventEmitter();
      fakeConn._client = fakeClient;
      fakeConn.initializing = Promise.reject(new Error('late init failure'));
      const origRemoveAll = fakeConn.removeAllListeners;
      const fakeQueue = Object.assign(new EventEmitter(), {
        connection: fakeConn,
        close: vi.fn(async () => {
          fakeConn.removeAllListeners();
        }),
      });
      await closeBullMqResourceSafely(fakeQueue);
      await closeBullMqResourceSafely(fakeQueue);
      await closeBullMqResourceSafely(fakeQueue);
      expect(fakeConn.removeAllListeners).toBe(origRemoveAll);
      expect(fakeConn.listenerCount('error')).toBeLessThanOrEqual(1);
      expect(fakeClient.listenerCount('error')).toBeLessThanOrEqual(1);
      expect(fakeQueue.listenerCount('error')).toBeLessThanOrEqual(1);

      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(unhandled).toEqual([]);
      expect(uncaught).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      process.off('uncaughtException', onUncaught);
    }
  });

  it('serializes concurrent onModuleDestroy/closeRedisClients teardowns and verifies BullMQ v5 / ioredis v5 compatibility contract', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const apiPkg = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
      dependencies: Record<string, string>;
    };
    expect(apiPkg.dependencies['bullmq']).toMatch(/^\^?5\./);
    expect(apiPkg.dependencies['ioredis']).toMatch(/^\^?5\./);

    // 1. Concurrent TelemetryIngestWorker.onModuleDestroy calls await the exact same in-flight close
    let releaseClose!: () => void;
    const closeGate = new Promise<void>((res) => {
      releaseClose = res;
    });
    const slowCloseFn = vi.fn(async () => {
      await closeGate;
    });
    const disabledRedis = new RedisService({
      ...resolveQueueRuntimeConfig(),
      driver: 'inline',
      redisUrl: null,
      workersEnabled: false,
    });
    const qSvc = new TelemetryQueueService({} as PrismaService, {} as AuditService, disabledRedis);
    const worker = new TelemetryIngestWorker(
      disabledRedis,
      {} as TelemetryProcessorService,
      qSvc,
    );
    (worker as unknown as { worker: unknown }).worker = Object.assign(new EventEmitter(), {
      close: slowCloseFn,
      connection: { status: 'ready', removeAllListeners: vi.fn(), quit: vi.fn().mockResolvedValue('OK') },
    });

    const p1 = worker.onModuleDestroy();
    const p2 = worker.onModuleDestroy();
    let secondSettledEarly = false;
    void p2.then(() => {
      secondSettledEarly = true;
    });
    await new Promise((r) => setTimeout(r, 15));
    expect(secondSettledEarly).toBe(false);
    releaseClose();
    await Promise.all([p1, p2]);
    expect(slowCloseFn).toHaveBeenCalledTimes(1);

    // 2. Concurrent MaintenanceSweeperWorker, TelemetryQueueService, RedisService, & RedisIoAdapter teardowns
    const sweeperClose = vi.fn().mockResolvedValue(undefined);
    const sweeper = new MaintenanceSweeperWorker(
      disabledRedis,
      {} as PrismaService,
      {} as AlertsService,
      {} as AuditService,
    );
    (sweeper as unknown as { worker: unknown }).worker = Object.assign(new EventEmitter(), {
      close: sweeperClose,
    });
    await Promise.all([sweeper.onModuleDestroy(), sweeper.onModuleDestroy()]);
    expect(sweeperClose).toHaveBeenCalledTimes(1);

    const queueClose = vi.fn().mockResolvedValue(undefined);
    (qSvc as unknown as { ingestQueue: unknown }).ingestQueue = Object.assign(new EventEmitter(), {
      close: queueClose,
    });
    await Promise.all([qSvc.onModuleDestroy(), qSvc.onModuleDestroy()]);
    expect(queueClose).toHaveBeenCalledTimes(1);

    const redisClientQuit = vi.fn().mockResolvedValue('OK');
    (disabledRedis as unknown as { managedClients: Set<unknown> }).managedClients.add({
      status: 'ready',
      quit: redisClientQuit,
      disconnect: vi.fn(),
    });
    await Promise.all([disabledRedis.onModuleDestroy(), disabledRedis.onModuleDestroy()]);
    expect(redisClientQuit).toHaveBeenCalledTimes(1);

    const adapter = new RedisIoAdapter({} as never, disabledRedis);
    expect(adapter.getStatus()).toMatchObject({
      configured: false,
      connected: false,
      mode: 'memory-fallback',
    });
    await Promise.all([adapter.closeRedisClients(), adapter.closeRedisClients()]);
  });
});
