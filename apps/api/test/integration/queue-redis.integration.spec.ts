import { ServiceUnavailableException } from '@nestjs/common';
import { VehicleStatus } from '@prisma/client';
import {
  type AuthContext,
  getPermissionsForRole,
  IngestProtocol,
  Role,
  TelemetryDataSource,
} from '@fleetos/shared-types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AlertsService } from '../../src/alerts/alerts.service';
import type { AuditService } from '../../src/audit/audit.service';
import type { GeofencesService } from '../../src/geofences/geofences.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import type { TelemetryGateway } from '../../src/gps/telemetry.gateway';
import { HealthController } from '../../src/health/health.controller';
import { HealthService } from '../../src/health/health.service';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { MaintenanceSweeperWorker } from '../../src/queues/maintenance-sweeper.worker';
import {
  JOB_INGEST_BATCH,
  TELEMETRY_INGEST_QUEUE,
} from '../../src/queues/queue.constants';
import { RedisIoAdapter } from '../../src/queues/redis-io.adapter';
import { RedisService } from '../../src/queues/redis.service';
import { TelemetryIngestWorker } from '../../src/queues/telemetry-ingest.worker';
import { TelemetryQueueService } from '../../src/queues/telemetry-queue.service';

const RUN_REDIS_INTEGRATION =
  process.env.RUN_REDIS_INTEGRATION_TESTS === 'true' &&
  Boolean(process.env.REDIS_URL?.trim());
const describeRedis = RUN_REDIS_INTEGRATION ? describe : describe.skip;

describeRedis('Redis & BullMQ Live Integration Suite', () => {
  let redisService: RedisService;
  let telemetryQueueService: TelemetryQueueService;

  beforeAll(async () => {
    const redisUrl = process.env.REDIS_URL!.trim();
    redisService = new RedisService({
      driver: 'bullmq',
      redisUrl,
      concurrency: 2,
      offlineSweeperCron: '*/2 * * * *',
      webhookReceiptReaperCron: '*/15 * * * *',
      workersEnabled: true,
      queuePrefix: `fleetos-it-redis-${Date.now()}`,
    });

    const mockPrisma = {
      runInTenantTransaction: vi.fn(async (_org: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          telemetryDeadLetter: {
            count: vi.fn().mockResolvedValue(0),
            create: vi.fn().mockResolvedValue({
              id: '99999999-9999-4999-8999-999999999991',
              createdAt: new Date(),
            }),
          },
        }),
      ),
    } as unknown as PrismaService;

    const mockAudit = { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService;
    telemetryQueueService = new TelemetryQueueService(mockPrisma, mockAudit, redisService);
    await telemetryQueueService.registerRepeatableSweepers();
  });

  afterAll(async () => {
    if (telemetryQueueService) {
      await telemetryQueueService.onModuleDestroy();
    }
    if (redisService) {
      await redisService.onModuleDestroy();
    }
  });

  it('enforces queue status tenant-scoping, connects Socket.IO Redis adapter, and falls back reliably on unreachable Redis', async () => {
    const ping = await redisService.ping();
    expect(ping.configured).toBe(true);
    expect(ping.healthy).toBe(true);

    const orgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const tenantAuth: AuthContext = {
      userId: '11111111-1111-4111-8111-111111111111',
      sessionId: '22222222-2222-4222-8222-222222222222',
      organizationId: orgId,
      email: 'admin@acme.com',
      role: Role.ORG_ADMIN,
      permissions: getPermissionsForRole(Role.ORG_ADMIN),
      isPlatformSuperAdmin: false,
    };
    const superAdminAuth: AuthContext = {
      ...tenantAuth,
      role: Role.PLATFORM_SUPER_ADMIN,
      permissions: getPermissionsForRole(Role.PLATFORM_SUPER_ADMIN),
      isPlatformSuperAdmin: true,
    };

    const tenantStatus = await telemetryQueueService.getQueueStatus(tenantAuth);
    expect(tenantStatus.scope).toBe('tenant');
    expect(tenantStatus.redisHealthy).toBe(true);
    expect(tenantStatus.ingestCounts).toBeUndefined();
    expect(tenantStatus.sweeperCounts).toBeUndefined();

    const platformStatus = await telemetryQueueService.getQueueStatus(superAdminAuth);
    expect(platformStatus.scope).toBe('platform');
    expect(platformStatus.redisHealthy).toBe(true);
    expect(platformStatus.sweeperCounts).toBeDefined();

    const redisAdapter = new RedisIoAdapter({} as never, redisService);
    const connected = await redisAdapter.connectToRedis({ scheduleBackgroundRecovery: false });
    expect(connected).toBe(true);
    expect(redisAdapter.getStatus().mode).toBe('redis');
    await redisAdapter.closeRedisClients();

    const unreachableRedis = new RedisService({
      driver: 'bullmq',
      redisUrl: 'redis://default:ci-secret-pw@127.0.0.1:6399/0',
      concurrency: 1,
      offlineSweeperCron: '*/2 * * * *',
      webhookReceiptReaperCron: '*/15 * * * *',
      workersEnabled: false,
    });
    const fallbackAdapter = new RedisIoAdapter({} as never, unreachableRedis);
    const fallbackConnected = await fallbackAdapter.connectToRedis({
      maxAttempts: 1,
      connectTimeoutMs: 400,
      scheduleBackgroundRecovery: false,
    });
    expect(fallbackConnected).toBe(false);
    expect(fallbackAdapter.getStatus().mode).toBe('memory-fallback');
    expect(fallbackAdapter.getStatus().lastError).not.toContain('ci-secret-pw');
    await fallbackAdapter.closeRedisClients();
    await unreachableRedis.onModuleDestroy();
  });

  it('enqueues a tenant-scoped telemetry batch to BullMQ and processes it end-to-end via Worker', async () => {
    const orgId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const cfgId = '27000000-0000-4000-8000-000000000001';

    const processedEvents: unknown[] = [];
    const tx = {
      gpsDevice: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'dev-redis-1',
          vehicleId: 'veh-redis-1',
          deviceIdentifier: 'REDIS-DEV-1',
          isSimulated: false,
          lastTelemetryAt: null,
          vehicle: {
            id: 'veh-redis-1',
            organizationId: orgId,
            archivedAt: null,
            status: VehicleStatus.ACTIVE,
          },
        }),
        update: vi.fn().mockResolvedValue({}),
      },
      telemetryEvent: {
        findUnique: vi.fn().mockResolvedValue(null),
        createMany: vi.fn().mockImplementation(async (arg: unknown) => {
          processedEvents.push(arg);
          return { count: 1 };
        }),
      },
      vehicleLocation: {
        findUnique: vi.fn().mockResolvedValue(null),
        upsert: vi.fn().mockResolvedValue({}),
      },
      integrationConfig: {
        update: vi.fn().mockResolvedValue({}),
      },
    };
    const mockPrisma = {
      runInTenantTransaction: vi.fn(async (_o: string, fn: (t: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    } as unknown as PrismaService;
    const processor = new TelemetryProcessorService(
      mockPrisma,
      { evaluateTelemetryPoint: vi.fn().mockResolvedValue([]) } as unknown as GeofencesService,
      { createOrDeduplicate: vi.fn() } as unknown as AlertsService,
      { broadcastTelemetry: vi.fn() } as unknown as TelemetryGateway,
    );

    const worker = new TelemetryIngestWorker(redisService, processor, telemetryQueueService);
    worker.onModuleInit();

    try {
      const queued = await telemetryQueueService.enqueueTelemetryBatch({
        organizationId: orgId,
        integrationConfigId: cfgId,
        ingestProtocol: IngestProtocol.WEBHOOK,
        queuedAt: new Date().toISOString(),
        readings: [
          {
            deviceIdentifier: 'REDIS-DEV-1',
            latitude: 19.076,
            longitude: 72.8777,
            speedKmh: 45,
            fuelLevelPct: 81.2,
            ingestProtocol: IngestProtocol.WEBHOOK,
            recordedAt: new Date(Date.now() - 5_000).toISOString(),
            dataSource: TelemetryDataSource.WEBHOOK,
            isSimulated: false,
          },
        ],
      });

      expect(queued.jobId).toBeTruthy();

      const deadline = Date.now() + 10_000;
      while (processedEvents.length === 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 100));
      }
      expect(processedEvents).toHaveLength(1);
      expect(TELEMETRY_INGEST_QUEUE).toBe('telemetry-ingest');
      expect(JOB_INGEST_BATCH).toBe('ingest-telemetry-batch');
    } finally {
      await worker.onModuleDestroy();
    }
  });

  it('D1-AUDIT-01: tracks real BullMQ worker lifecycle transitions against live Redis in HealthService & HealthController', async () => {
    const dbReadyPrisma = {
      isDatabaseReady: vi.fn().mockResolvedValue(true),
    } as unknown as PrismaService;
    const processor = { processReadings: vi.fn() } as unknown as TelemetryProcessorService;

    const ingestWorker = new TelemetryIngestWorker(redisService, processor, telemetryQueueService);
    const sweeperWorker = new MaintenanceSweeperWorker(
      redisService,
      dbReadyPrisma,
      {} as AlertsService,
      {} as AuditService,
    );
    const healthService = new HealthService(dbReadyPrisma, redisService, ingestWorker, sweeperWorker);
    const healthController = new HealthController(healthService);

    // Before onModuleInit(), enabled workers MUST NOT report running/ready
    const preInitStatus = await healthService.getReadiness();
    expect(preInitStatus.status).toBe('degraded');
    expect(preInitStatus.redis).toBe('connected');
    expect(preInitStatus.workers.status).toBe('initializing');
    await expect(healthController.getReadiness()).rejects.toThrow(ServiceUnavailableException);

    ingestWorker.onModuleInit();
    sweeperWorker.onModuleInit();

    try {
      const deadline = Date.now() + 10_000;
      let latest = await healthService.getReadiness();
      while (latest.workers.status !== 'running' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
        latest = await healthService.getReadiness();
      }
      expect(latest.status).toBe('ready');
      expect(latest.workers.status).toBe('running');
      expect(latest.workers.deploymentMode).toBe('combined');
      expect(latest.workers.telemetryIngest).toEqual({
        status: 'running',
        initialized: true,
        running: true,
      });
      expect(latest.workers.maintenanceSweeper).toEqual({
        status: 'running',
        initialized: true,
        running: true,
      });

      // Closing one worker marks combined workers 'unavailable' and flips /health/ready to 503
      await sweeperWorker.onModuleDestroy();
      const postClose = await healthService.getReadiness();
      expect(postClose.status).toBe('degraded');
      expect(postClose.workers.status).toBe('unavailable');
      expect(postClose.workers.maintenanceSweeper.status).toBe('unavailable');
      await expect(healthController.getReadiness()).rejects.toThrow(ServiceUnavailableException);
    } finally {
      await sweeperWorker.onModuleDestroy();
      await ingestWorker.onModuleDestroy();
    }
  });
});
