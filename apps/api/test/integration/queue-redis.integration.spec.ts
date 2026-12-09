import { VehicleStatus } from '@prisma/client';
import { IngestProtocol, TelemetryDataSource } from '@fleetos/shared-types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AlertsService } from '../../src/alerts/alerts.service';
import type { AuditService } from '../../src/audit/audit.service';
import type { GeofencesService } from '../../src/geofences/geofences.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import type { TelemetryGateway } from '../../src/gps/telemetry.gateway';
import type { PrismaService } from '../../src/prisma/prisma.service';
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
    });

    const mockPrisma = {
      runInTenantTransaction: vi.fn(async (_org: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          telemetryDeadLetter: {
            create: vi.fn().mockResolvedValue({ id: '99999999-9999-4999-8999-999999999991', createdAt: new Date() }),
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

  it('pings Redis, connects Socket.IO Redis adapter pub/sub clients, and registers repeatable sweepers', async () => {
    const ping = await redisService.ping();
    expect(ping.configured).toBe(true);
    expect(ping.healthy).toBe(true);

    const status = await telemetryQueueService.getQueueStatus();
    expect(status.redisHealthy).toBe(true);
    expect(status.driver).toBe('bullmq');
    expect(status.sweeperCounts).toBeDefined();

    const redisAdapter = new RedisIoAdapter({} as never, redisService);
    const connected = await redisAdapter.connectToRedis();
    expect(connected).toBe(true);
    await redisAdapter.closeRedisClients();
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
        create: vi.fn().mockImplementation(async (arg: unknown) => {
          processedEvents.push(arg);
          return {};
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
});
