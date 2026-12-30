import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { UnrecoverableError, Worker, type ConnectionOptions } from 'bullmq';
import { TelemetryProcessorService, type IngestOutcome } from '../gps/telemetry-processor.service';
import {
  closeBullMqResourceSafely,
  sanitizeConnectionErrorMessage,
  type BullMqClosableResource,
} from './queue.config';
import {
  DEFAULT_JOB_ATTEMPTS,
  JOB_INGEST_BATCH,
  TELEMETRY_INGEST_QUEUE,
  type TelemetryIngestJobPayload,
} from './queue.constants';
import { RedisService } from './redis.service';
import { TelemetryQueueService } from './telemetry-queue.service';
import { WorkerHealthTracker, type WorkerComponentHealth } from './worker-health';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TelemetryWorkerJobLike {
  id?: string;
  name: string;
  data: TelemetryIngestJobPayload;
  attemptsMade: number;
  opts?: { attempts?: number };
}

@Injectable()
export class TelemetryIngestWorker implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TelemetryIngestWorker.name);
  private worker: Worker<TelemetryIngestJobPayload, IngestOutcome> | null = null;
  private destroyPromise: Promise<void> | null = null;
  private readonly pendingTerminalFailures = new Set<Promise<void>>();
  private readonly healthTracker = new WorkerHealthTracker();

  constructor(
    private readonly redisService: RedisService,
    private readonly telemetryProcessor: TelemetryProcessorService,
    private readonly telemetryQueueService: TelemetryQueueService,
  ) {}

  onModuleInit(): void {
    const config = this.redisService.getConfig();
    if (!config.workersEnabled) {
      return;
    }

    this.healthTracker.markInitializing();
    const base = this.redisService.buildRedisOptions('worker-ingest', false);
    if (!base) {
      this.healthTracker.markInitFailed(
        new Error('Redis connection options missing for TelemetryIngestWorker'),
      );
      return;
    }

    try {
      const worker = new Worker<TelemetryIngestJobPayload, IngestOutcome>(
        TELEMETRY_INGEST_QUEUE,
        (job) => this.handleJob(job),
        {
          connection: base as ConnectionOptions,
          concurrency: config.concurrency,
          ...(config.queuePrefix ? { prefix: config.queuePrefix } : {}),
        },
      );

      this.healthTracker.attachWorkerEvents(worker, (sanitized) => {
        this.logger.warn(`TelemetryIngestWorker Redis error: ${sanitized}`);
      });

      worker.on('failed', (job, error) => {
        this.onWorkerFailed(job, error);
      });

      this.worker = worker;
    } catch (error) {
      this.worker = null;
      this.healthTracker.markInitFailed(error);
      this.logger.error(
        `Failed to initialize TelemetryIngestWorker: ${sanitizeConnectionErrorMessage(error)}`,
      );
    }
  }

  getHealthStatus(redisHealthy: boolean): WorkerComponentHealth {
    return this.healthTracker.getHealth(
      this.redisService.getConfig().workersEnabled,
      this.worker,
      redisHealthy,
    );
  }

  /**
   * Tracks terminal DLQ recording promises so graceful worker shutdown never exits
   * before dead-letter rows finish committing.
   */
  onWorkerFailed(job: TelemetryWorkerJobLike | undefined, error: Error): void {
    if (!job) return;
    const maxAttempts = job.opts?.attempts ?? DEFAULT_JOB_ATTEMPTS;
    const isUnrecoverable = error instanceof UnrecoverableError;
    if (isUnrecoverable || job.attemptsMade >= maxAttempts) {
      const tracked = this.handleTerminalFailure(job, error).finally(() => {
        this.pendingTerminalFailures.delete(tracked);
      });
      this.pendingTerminalFailures.add(tracked);
    }
  }

  getPendingTerminalFailureCount(): number {
    return this.pendingTerminalFailures.size;
  }

  async drainPendingTerminalFailures(): Promise<void> {
    while (this.pendingTerminalFailures.size > 0) {
      await Promise.allSettled(Array.from(this.pendingTerminalFailures));
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.destroyPromise) {
      return this.destroyPromise;
    }
    this.destroyPromise = (async () => {
      this.healthTracker.markClosing();
      if (this.worker) {
        const worker = this.worker;
        this.worker = null;
        await closeBullMqResourceSafely(worker as unknown as BullMqClosableResource);
      }
      this.healthTracker.markClosed();
      await this.drainPendingTerminalFailures();
    })().finally(() => {
      this.destroyPromise = null;
    });
    return this.destroyPromise;
  }

  async handleJob(job: TelemetryWorkerJobLike): Promise<IngestOutcome> {
    if (job.name !== JOB_INGEST_BATCH) {
      throw new UnrecoverableError(`Unsupported telemetry job name: ${job.name}`);
    }

    const { organizationId, integrationConfigId, readings } = job.data ?? {};
    if (
      typeof organizationId !== 'string' ||
      !UUID_REGEX.test(organizationId) ||
      typeof integrationConfigId !== 'string' ||
      !UUID_REGEX.test(integrationConfigId) ||
      !Array.isArray(readings) ||
      readings.length === 0
    ) {
      throw new UnrecoverableError('Malformed telemetry batch job payload.');
    }

    return this.telemetryProcessor.processReadings(
      organizationId,
      integrationConfigId,
      readings,
    );
  }

  async handleTerminalFailure(job: TelemetryWorkerJobLike, error: Error): Promise<void> {
    const orgId = job.data?.organizationId;
    if (!orgId || !UUID_REGEX.test(orgId)) {
      this.logger.error(
        `Dropping dead-letter recording for job=${job.id ?? 'unknown'}: invalid organizationId`,
      );
      return;
    }

    const integrationConfigId =
      job.data?.integrationConfigId && UUID_REGEX.test(job.data.integrationConfigId)
        ? job.data.integrationConfigId
        : null;

    try {
      await this.telemetryQueueService.recordDeadLetter({
        organizationId: orgId,
        integrationConfigId,
        jobId: String(job.id ?? 'unknown'),
        queueName: TELEMETRY_INGEST_QUEUE,
        ingestProtocol: job.data?.ingestProtocol ?? 'WEBHOOK',
        payload: job.data,
        errorMessage: sanitizeConnectionErrorMessage(error) || 'Terminal worker failure',
        attemptsMade: job.attemptsMade,
      });
    } catch (dlqError) {
      this.logger.error(
        `Failed to record dead letter for job=${job.id ?? 'unknown'} org=${orgId}: ${sanitizeConnectionErrorMessage(dlqError)}`,
      );
    }
  }
}
