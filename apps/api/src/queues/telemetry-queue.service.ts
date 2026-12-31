import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DeadLetterStatus as PrismaDeadLetterStatus, Prisma } from '@prisma/client';
import { AuthContext, DeadLetterStatus, TelemetryDeadLetterView } from '@fleetos/shared-types';
import { Queue, type ConnectionOptions, type JobsOptions } from 'bullmq';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  DEFAULT_BACKOFF_DELAY_MS,
  DEFAULT_JOB_ATTEMPTS,
  JOB_DEAD_LETTER_EVENT,
  JOB_DRAIN_AUDIT_OUTBOX,
  JOB_INGEST_BATCH,
  JOB_PURGE_EXPIRED_EXPORTS,
  JOB_PURGE_EXPIRED_RECEIPTS,
  JOB_SCAN_EXPIRING_DOCUMENTS,
  JOB_SWEEP_OFFLINE_DEVICES,
  MAINTENANCE_SWEEPER_QUEUE,
  TELEMETRY_DLQ_QUEUE,
  TELEMETRY_INGEST_QUEUE,
  type MaintenanceSweeperJobPayload,
  type TelemetryDeadLetterJobPayload,
  type TelemetryIngestJobPayload,
} from './queue.constants';
import {
  closeBullMqResourceSafely,
  sanitizeConnectionErrorMessage,
  type BullMqClosableResource,
} from './queue.config';
import { RedisService } from './redis.service';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const VALID_DEAD_LETTER_STATUSES = new Set<string>(Object.values(DeadLetterStatus));

export interface TenantDeadLetterSummary {
  pending: number;
  requeued: number;
  discarded: number;
}

export interface QueueStatusSnapshot {
  scope: 'tenant' | 'platform';
  organizationId: string;
  driver: string;
  workersEnabled: boolean;
  redisConfigured: boolean;
  redisHealthy: boolean;
  tenantDeadLetters: TenantDeadLetterSummary;
  ingestCounts?: Record<string, number>;
  dlqCounts?: Record<string, number>;
  sweeperCounts?: Record<string, number>;
}

/**
 * Computes dead-letter counts strictly inside a single tenant's PostgreSQL RLS transaction.
 */
export async function computeTenantDeadLetterSummary(
  prisma: PrismaService,
  organizationId: string,
): Promise<TenantDeadLetterSummary> {
  return prisma.runInTenantTransaction(organizationId, async (tx) => {
    const [pending, requeued, discarded] = await Promise.all([
      tx.telemetryDeadLetter.count({
        where: { organizationId, status: PrismaDeadLetterStatus.PENDING },
      }),
      tx.telemetryDeadLetter.count({
        where: { organizationId, status: PrismaDeadLetterStatus.REQUEUED },
      }),
      tx.telemetryDeadLetter.count({
        where: { organizationId, status: PrismaDeadLetterStatus.DISCARDED },
      }),
    ]);
    return { pending, requeued, discarded };
  });
}

export interface RecordDeadLetterInput {
  organizationId: string;
  integrationConfigId: string | null;
  jobId: string;
  queueName: string;
  ingestProtocol: string;
  payload: unknown;
  errorMessage: string;
  attemptsMade: number;
}

@Injectable()
export class TelemetryQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelemetryQueueService.name);
  private ingestQueue: Queue<TelemetryIngestJobPayload> | null = null;
  private dlqQueue: Queue<TelemetryDeadLetterJobPayload> | null = null;
  private sweeperQueue: Queue<MaintenanceSweeperJobPayload> | null = null;
  private destroyPromise: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
    private readonly redisService: RedisService,
  ) {}

  isAsyncIngestionEnabled(): boolean {
    return this.redisService.getConfig().driver === 'bullmq';
  }

  async onModuleInit(): Promise<void> {
    if (!this.redisService.getConfig().workersEnabled) {
      return;
    }

    try {
      await this.registerRepeatableSweepers();
    } catch (error) {
      this.logger.warn(
        `Unable to register repeatable BullMQ sweepers during init: ${sanitizeConnectionErrorMessage(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.destroyPromise) {
      return this.destroyPromise;
    }
    this.destroyPromise = (async () => {
      const queues = [this.ingestQueue, this.dlqQueue, this.sweeperQueue].filter(
        (q): q is Queue => q !== null,
      );
      this.ingestQueue = null;
      this.dlqQueue = null;
      this.sweeperQueue = null;
      await Promise.allSettled(
        queues.map((q) => closeBullMqResourceSafely(q as unknown as BullMqClosableResource)),
      );
    })().finally(() => {
      this.destroyPromise = null;
    });
    return this.destroyPromise;
  }

  private getConnectionOptions(role: string): ConnectionOptions {
    const base = this.redisService.buildRedisOptions(role, false);
    if (!base) {
      throw new ServiceUnavailableException(
        'Redis connection is not configured for asynchronous BullMQ queues.',
      );
    }
    return base as ConnectionOptions;
  }

  private ensureIngestQueue(): Queue<TelemetryIngestJobPayload> {
    const prefix = this.redisService.getConfig().queuePrefix;
    const prefixOpt = prefix ? { prefix } : {};

    if (!this.ingestQueue) {
      this.ingestQueue = new Queue<TelemetryIngestJobPayload>(TELEMETRY_INGEST_QUEUE, {
        connection: this.getConnectionOptions('queue-ingest'),
        ...prefixOpt,
        defaultJobOptions: {
          attempts: DEFAULT_JOB_ATTEMPTS,
          backoff: { type: 'exponential', delay: DEFAULT_BACKOFF_DELAY_MS },
          removeOnComplete: { count: 1000, age: 3600 },
          removeOnFail: { count: 5000, age: 86_400 },
        },
      });
      this.ingestQueue.on('error', (err) => {
        this.logger.warn(`BullMQ ingest queue error: ${sanitizeConnectionErrorMessage(err)}`);
      });
    }

    return this.ingestQueue;
  }

  private ensureDlqQueue(): Queue<TelemetryDeadLetterJobPayload> {
    const prefix = this.redisService.getConfig().queuePrefix;
    const prefixOpt = prefix ? { prefix } : {};

    if (!this.dlqQueue) {
      this.dlqQueue = new Queue<TelemetryDeadLetterJobPayload>(TELEMETRY_DLQ_QUEUE, {
        connection: this.getConnectionOptions('queue-dlq'),
        ...prefixOpt,
        defaultJobOptions: {
          removeOnComplete: false,
          removeOnFail: false,
        },
      });
      this.dlqQueue.on('error', (err) => {
        this.logger.warn(`BullMQ DLQ error: ${sanitizeConnectionErrorMessage(err)}`);
      });
    }

    return this.dlqQueue;
  }

  private ensureSweeperQueue(): Queue<MaintenanceSweeperJobPayload> {
    const prefix = this.redisService.getConfig().queuePrefix;
    const prefixOpt = prefix ? { prefix } : {};

    if (!this.sweeperQueue) {
      this.sweeperQueue = new Queue<MaintenanceSweeperJobPayload>(MAINTENANCE_SWEEPER_QUEUE, {
        connection: this.getConnectionOptions('queue-sweeper'),
        ...prefixOpt,
        defaultJobOptions: {
          attempts: 2,
          backoff: { type: 'fixed', delay: 5_000 },
          removeOnComplete: { count: 100 },
          removeOnFail: { count: 100 },
        },
      });
      this.sweeperQueue.on('error', (err) => {
        this.logger.warn(`BullMQ sweeper queue error: ${sanitizeConnectionErrorMessage(err)}`);
      });
    }

    return this.sweeperQueue;
  }

  private ensureQueuesInitialized(): {
    ingestQueue: Queue<TelemetryIngestJobPayload>;
    dlqQueue: Queue<TelemetryDeadLetterJobPayload>;
    sweeperQueue: Queue<MaintenanceSweeperJobPayload>;
  } {
    return {
      ingestQueue: this.ensureIngestQueue(),
      dlqQueue: this.ensureDlqQueue(),
      sweeperQueue: this.ensureSweeperQueue(),
    };
  }

  async registerRepeatableSweepers(): Promise<void> {
    const config = this.redisService.getConfig();
    if (!this.redisService.isConfigured()) return;

    const { sweeperQueue } = this.ensureQueuesInitialized();
    await sweeperQueue.upsertJobScheduler(
      JOB_SWEEP_OFFLINE_DEVICES,
      { pattern: config.offlineSweeperCron },
      { name: JOB_SWEEP_OFFLINE_DEVICES, data: {} },
    );
    await sweeperQueue.upsertJobScheduler(
      JOB_PURGE_EXPIRED_RECEIPTS,
      { pattern: config.webhookReceiptReaperCron },
      { name: JOB_PURGE_EXPIRED_RECEIPTS, data: {} },
    );
    await sweeperQueue.upsertJobScheduler(
      JOB_SCAN_EXPIRING_DOCUMENTS,
      { pattern: config.documentExpirySweeperCron ?? '0 */6 * * *' },
      { name: JOB_SCAN_EXPIRING_DOCUMENTS, data: {} },
    );
    await sweeperQueue.upsertJobScheduler(
      JOB_PURGE_EXPIRED_EXPORTS,
      { pattern: config.exportPurgeCron ?? '0 3 * * *' },
      { name: JOB_PURGE_EXPIRED_EXPORTS, data: {} },
    );
    await sweeperQueue.upsertJobScheduler(
      JOB_DRAIN_AUDIT_OUTBOX,
      { pattern: '*/1 * * * *' },
      { name: JOB_DRAIN_AUDIT_OUTBOX, data: {} },
    );
  }

  async enqueueTelemetryBatch(
    payload: TelemetryIngestJobPayload,
    jobOptions?: JobsOptions,
  ): Promise<{ jobId: string }> {
    if (!UUID_REGEX.test(payload.organizationId) || !UUID_REGEX.test(payload.integrationConfigId)) {
      throw new BadRequestException('Telemetry job requires valid UUID tenant and integration IDs.');
    }
    if (!Array.isArray(payload.readings) || payload.readings.length === 0) {
      throw new BadRequestException('Telemetry job requires at least one reading.');
    }

    try {
      const ingestQueue = this.ensureIngestQueue();
      const enqueueTimeoutMs = process.env.NODE_ENV === 'test' ? 1_000 : 3_000;
      if (typeof ingestQueue.waitUntilReady === 'function') {
        // Attach a fallback rejection handler before racing with timeout/close so losing waitUntilReady never emits UnhandledRejection.
        const readyPromise = Promise.resolve(ingestQueue.waitUntilReady());
        readyPromise.catch(() => undefined);
        let timeoutHandle: NodeJS.Timeout | undefined;
        try {
          await Promise.race([
            readyPromise,
            new Promise<never>((_, reject) => {
              timeoutHandle = setTimeout(
                () => reject(new Error(`Redis queue readiness timed out after ${enqueueTimeoutMs}ms`)),
                enqueueTimeoutMs,
              );
              timeoutHandle.unref?.();
            }),
          ]);
        } finally {
          if (timeoutHandle) {
            clearTimeout(timeoutHandle);
          }
        }
      }
      const job = await ingestQueue.add(JOB_INGEST_BATCH, payload, jobOptions);
      return { jobId: job.id ?? 'queued' };
    } catch (error) {
      this.logger.error(
        `Failed to enqueue telemetry batch for org=${payload.organizationId}: ${sanitizeConnectionErrorMessage(error)}`,
      );
      throw new ServiceUnavailableException(
        'Telemetry ingestion queue is temporarily unavailable; retry webhook delivery.',
      );
    }
  }

  async recordDeadLetter(input: RecordDeadLetterInput): Promise<{ deadLetterId: string }> {
    if (!UUID_REGEX.test(input.organizationId)) {
      throw new BadRequestException('Dead letter requires valid organizationId UUID.');
    }
    if (input.integrationConfigId && !UUID_REGEX.test(input.integrationConfigId)) {
      throw new BadRequestException('Dead letter requires valid integrationConfigId UUID.');
    }

    const row = await this.prisma.runInTenantTransaction(input.organizationId, async (tx) => {
      const created = await tx.telemetryDeadLetter.create({
        data: {
          organizationId: input.organizationId,
          integrationConfigId: input.integrationConfigId,
          jobId: input.jobId.slice(0, 128),
          queueName: input.queueName.slice(0, 64),
          ingestProtocol: input.ingestProtocol.slice(0, 32),
          payloadJson: input.payload as Prisma.InputJsonValue,
          errorMessage: input.errorMessage.slice(0, 4000),
          attemptsMade: Math.max(0, Math.trunc(input.attemptsMade)),
          status: PrismaDeadLetterStatus.PENDING,
        },
        select: { id: true, createdAt: true },
      });

      await this.auditService.record(
        {
          organizationId: input.organizationId,
          actorUserId: null,
          action: 'TELEMETRY_INGEST_DEAD_LETTERED',
          resourceType: 'TelemetryDeadLetter',
          resourceId: created.id,
          metadata: {
            jobId: input.jobId,
            queueName: input.queueName,
            ingestProtocol: input.ingestProtocol,
            attemptsMade: input.attemptsMade,
          },
        },
        tx,
      );

      return created;
    });

    if (this.isAsyncIngestionEnabled() && this.redisService.isConfigured()) {
      try {
        const dlqQueue = this.ensureDlqQueue();
        await dlqQueue.add(JOB_DEAD_LETTER_EVENT, {
          deadLetterId: row.id,
          organizationId: input.organizationId,
          integrationConfigId: input.integrationConfigId,
          jobId: input.jobId,
          ingestProtocol: input.ingestProtocol,
          errorMessage: input.errorMessage.slice(0, 1000),
          attemptsMade: input.attemptsMade,
          failedAt: row.createdAt.toISOString(),
        });
      } catch (error) {
        this.logger.warn(
          `Unable to mirror dead-letter ${row.id} into Redis DLQ: ${sanitizeConnectionErrorMessage(error)}`,
        );
      }
    }

    return { deadLetterId: row.id };
  }

  async listDeadLetters(
    auth: AuthContext,
    statusFilter?: DeadLetterStatus,
  ): Promise<TelemetryDeadLetterView[]> {
    if (statusFilter !== undefined && !VALID_DEAD_LETTER_STATUSES.has(statusFilter)) {
      throw new BadRequestException('Invalid dead-letter status filter.');
    }

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.telemetryDeadLetter.findMany({
        where: {
          organizationId: auth.organizationId,
          ...(statusFilter ? { status: statusFilter as unknown as PrismaDeadLetterStatus } : {}),
        },
        orderBy: { createdAt: 'desc' },
        take: 100,
      });

      return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        integrationConfigId: row.integrationConfigId,
        jobId: row.jobId,
        queueName: row.queueName,
        ingestProtocol: row.ingestProtocol,
        errorMessage: row.errorMessage,
        attemptsMade: row.attemptsMade,
        status: row.status as unknown as DeadLetterStatus,
        requeuedAt: row.requeuedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      }));
    });
  }

  async getQueueStatus(auth: AuthContext): Promise<QueueStatusSnapshot> {
    const config = this.redisService.getConfig();
    const tenantDeadLetters = await computeTenantDeadLetterSummary(this.prisma, auth.organizationId);
    const health = await this.redisService.ping();
    const isPlatformSuperAdmin = auth.isPlatformSuperAdmin === true;

    // Global BullMQ queue counts are platform-wide metadata; ordinary tenant users receive only tenant-scoped stats.
    if (!isPlatformSuperAdmin || !health.healthy) {
      return {
        scope: isPlatformSuperAdmin ? 'platform' : 'tenant',
        organizationId: auth.organizationId,
        driver: config.driver,
        workersEnabled: config.workersEnabled,
        redisConfigured: health.configured,
        redisHealthy: health.healthy,
        tenantDeadLetters,
      };
    }

    try {
      const { ingestQueue, dlqQueue, sweeperQueue } = this.ensureQueuesInitialized();
      const [ingestCounts, dlqCounts, sweeperCounts] = await Promise.all([
        ingestQueue.getJobCounts(),
        dlqQueue.getJobCounts(),
        sweeperQueue.getJobCounts(),
      ]);

      return {
        scope: 'platform',
        organizationId: auth.organizationId,
        driver: config.driver,
        workersEnabled: config.workersEnabled,
        redisConfigured: true,
        redisHealthy: true,
        tenantDeadLetters,
        ingestCounts,
        dlqCounts,
        sweeperCounts,
      };
    } catch {
      return {
        scope: 'platform',
        organizationId: auth.organizationId,
        driver: config.driver,
        workersEnabled: config.workersEnabled,
        redisConfigured: health.configured,
        redisHealthy: false,
        tenantDeadLetters,
      };
    }
  }
}
