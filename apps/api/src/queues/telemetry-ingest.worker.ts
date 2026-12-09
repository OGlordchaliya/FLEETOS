import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { UnrecoverableError, Worker, type ConnectionOptions } from 'bullmq';
import { TelemetryProcessorService, type IngestOutcome } from '../gps/telemetry-processor.service';
import {
  DEFAULT_JOB_ATTEMPTS,
  JOB_INGEST_BATCH,
  TELEMETRY_INGEST_QUEUE,
  type TelemetryIngestJobPayload,
} from './queue.constants';
import { RedisService } from './redis.service';
import { TelemetryQueueService } from './telemetry-queue.service';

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

    const base = this.redisService.buildRedisOptions('worker-ingest', false);
    if (!base) return;

    this.worker = new Worker<TelemetryIngestJobPayload, IngestOutcome>(
      TELEMETRY_INGEST_QUEUE,
      (job) => this.handleJob(job),
      {
        connection: base as ConnectionOptions,
        concurrency: config.concurrency,
      },
    );

    this.worker.on('error', (error) => {
      this.logger.warn(`TelemetryIngestWorker Redis error: ${error.message}`);
    });

    this.worker.on('failed', (job, error) => {
      if (!job) return;
      const maxAttempts = job.opts.attempts ?? DEFAULT_JOB_ATTEMPTS;
      const isUnrecoverable = error instanceof UnrecoverableError;
      if (isUnrecoverable || job.attemptsMade >= maxAttempts) {
        void this.handleTerminalFailure(job, error);
      }
    });
  }

  async onModuleDestroy(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
      this.worker = null;
    }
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
        errorMessage: error.message || 'Terminal worker failure',
        attemptsMade: job.attemptsMade,
      });
    } catch (dlqError) {
      const msg = dlqError instanceof Error ? dlqError.message : 'Unknown error';
      this.logger.error(
        `Failed to record dead letter for job=${job.id ?? 'unknown'} org=${orgId}: ${msg}`,
      );
    }
  }
}
