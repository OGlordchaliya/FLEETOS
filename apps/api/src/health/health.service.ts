import { Injectable, Optional } from '@nestjs/common';
import { ObjectStorageService } from '../documents/object-storage.service';
import { VirusScannerService, type AntivirusHealthReport } from '../documents/virus-scanner.interface';
import { PrismaService } from '../prisma/prisma.service';
import { MaintenanceSweeperWorker } from '../queues/maintenance-sweeper.worker';
import type { QueueDriver } from '../queues/queue.constants';
import { RedisService } from '../queues/redis.service';
import { TelemetryIngestWorker } from '../queues/telemetry-ingest.worker';
import type {
  WorkerComponentHealth,
  WorkerComponentStatus,
  WorkerDeploymentMode,
  WorkersReadiness,
} from '../queues/worker-health';

export interface HealthStatus {
  status: 'ok';
  service: string;
  version: string;
  environment: string;
  timestamp: string;
}

export interface ReadinessStatus {
  status: 'ready' | 'degraded';
  database: 'connected' | 'disconnected';
  queueDriver: QueueDriver;
  redis: 'connected' | 'disconnected' | 'not_configured';
  storage: 'connected' | 'disconnected' | 'not_configured';
  antivirus: AntivirusHealthReport;
  workers: WorkersReadiness;
  timestamp: string;
}

function aggregateWorkerStatus(
  workersEnabled: boolean,
  ingest: WorkerComponentHealth,
  sweeper: WorkerComponentHealth,
): WorkerComponentStatus {
  if (!workersEnabled) {
    return 'disabled';
  }
  if (ingest.status === 'unavailable' || sweeper.status === 'unavailable') {
    return 'unavailable';
  }
  if (ingest.status === 'initializing' || sweeper.status === 'initializing') {
    return 'initializing';
  }
  if (ingest.status === 'running' && sweeper.status === 'running') {
    return 'running';
  }
  return 'unavailable';
}

function resolveDeploymentMode(queueDriver: QueueDriver, workersEnabled: boolean): WorkerDeploymentMode {
  if (queueDriver !== 'bullmq') {
    return 'inline';
  }
  return workersEnabled ? 'combined' : 'api_only';
}

@Injectable()
export class HealthService {
  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly redisService?: RedisService,
    @Optional() private readonly telemetryIngestWorker?: TelemetryIngestWorker,
    @Optional() private readonly maintenanceSweeperWorker?: MaintenanceSweeperWorker,
    @Optional() private readonly objectStorage?: ObjectStorageService,
    @Optional() private readonly virusScanner?: VirusScannerService,
  ) {}

  getStatus(): HealthStatus {
    return {
      status: 'ok',
      service: 'fleetos-api',
      version: '0.1.0',
      environment: process.env.NODE_ENV ?? 'development',
      timestamp: new Date().toISOString(),
    };
  }

  async getReadiness(): Promise<ReadinessStatus> {
    const dbReady = this.prisma ? await this.prisma.isDatabaseReady() : false;
    const queueConfig = this.redisService?.getConfig();
    const queueDriver = queueConfig?.driver ?? 'inline';
    const workersEnabled = queueDriver === 'bullmq' && Boolean(queueConfig?.workersEnabled);
    const redisReport = this.redisService ? await this.redisService.ping() : null;

    let redisStatus: ReadinessStatus['redis'] = 'not_configured';
    if (redisReport?.configured) {
      redisStatus = redisReport.healthy ? 'connected' : 'disconnected';
    }

    const redisHealthy = redisStatus === 'connected';
    const queueReady = queueDriver !== 'bullmq' || redisHealthy;

    const missingWorkerError = (name: string): WorkerComponentHealth => ({
      status: 'unavailable',
      initialized: false,
      running: false,
      error: `${name} worker is not registered in this process`,
    });

    const telemetryIngest: WorkerComponentHealth = !workersEnabled
      ? { status: 'disabled', initialized: false, running: false }
      : this.telemetryIngestWorker
        ? this.telemetryIngestWorker.getHealthStatus(redisHealthy)
        : missingWorkerError('TelemetryIngest');

    const maintenanceSweeper: WorkerComponentHealth = !workersEnabled
      ? { status: 'disabled', initialized: false, running: false }
      : this.maintenanceSweeperWorker
        ? this.maintenanceSweeperWorker.getHealthStatus(redisHealthy)
        : missingWorkerError('MaintenanceSweeper');

    const workersStatus = aggregateWorkerStatus(workersEnabled, telemetryIngest, maintenanceSweeper);
    const workersReady = !workersEnabled || workersStatus === 'running';

    const storageReport = this.objectStorage
      ? await this.objectStorage.checkHealth()
      : { configured: false, healthy: false, status: 'not_configured' as const, bucket: null };
    const storageReady = !storageReport.configured || storageReport.healthy;

    const antivirusReport: AntivirusHealthReport = this.virusScanner
      ? await this.virusScanner.checkHealth()
      : {
          configured: false,
          healthy: false,
          status: 'not_configured',
          engine: 'none-fail-closed',
        };
    // Only degrade readiness if an external AV engine is explicitly configured and unreachable.
    const antivirusReady = !antivirusReport.configured || antivirusReport.healthy;

    return {
      status: dbReady && queueReady && workersReady && storageReady && antivirusReady ? 'ready' : 'degraded',
      database: dbReady ? 'connected' : 'disconnected',
      queueDriver,
      redis: redisStatus,
      storage: storageReport.status,
      antivirus: antivirusReport,
      workers: {
        status: workersStatus,
        enabled: workersEnabled,
        deploymentMode: resolveDeploymentMode(queueDriver, workersEnabled),
        telemetryIngest,
        maintenanceSweeper,
      },
      timestamp: new Date().toISOString(),
    };
  }
}
