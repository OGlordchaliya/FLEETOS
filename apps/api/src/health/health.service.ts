import { Inject, Injectable, Optional } from '@nestjs/common';
import { AuditService, type AuditReliabilityReport } from '../audit/audit.service';
import { ObjectStorageService } from '../documents/object-storage.service';
import { VirusScannerService, type AntivirusHealthReport } from '../documents/virus-scanner.interface';
import { TcpTelemetryService } from '../gps/tcp-telemetry.service';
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

export interface TcpIngestHealthReport {
  status: 'disabled' | 'active' | 'restarting' | 'unavailable';
  enabled: boolean;
  configured: boolean;
  validated: boolean;
  active: boolean;
  verified: boolean;
  operationallyReady: boolean;
  policySynchronized: boolean;
  listening: boolean;
  tlsEnabled: boolean;
  mtlsEnabled: boolean;
  mtlsConfigured: boolean;
  tlsCertExpiresAt: string | null;
  tlsCertFingerprint256: string | null;
  lastTlsRotationStatus: 'none' | 'succeeded' | 'failed';
  lastRestartStatus: 'none' | 'succeeded' | 'rolled_back' | 'failed';
  lastError: string | null;
}

export interface ReadinessStatus {
  status: 'ready' | 'degraded';
  database: 'connected' | 'disconnected';
  queueDriver: QueueDriver;
  redis: 'connected' | 'disconnected' | 'not_configured';
  storage: 'connected' | 'disconnected' | 'not_configured';
  antivirus: AntivirusHealthReport;
  workers: WorkersReadiness;
  tcpIngest: TcpIngestHealthReport;
  auditReliability?: AuditReliabilityReport;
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
    @Optional() @Inject(PrismaService) private readonly prisma?: PrismaService,
    @Optional() @Inject(RedisService) private readonly redisService?: RedisService,
    @Optional() @Inject(TelemetryIngestWorker) private readonly telemetryIngestWorker?: TelemetryIngestWorker,
    @Optional() @Inject(MaintenanceSweeperWorker) private readonly maintenanceSweeperWorker?: MaintenanceSweeperWorker,
    @Optional() @Inject(ObjectStorageService) private readonly objectStorage?: ObjectStorageService,
    @Optional() @Inject(VirusScannerService) private readonly virusScanner?: VirusScannerService,
    @Optional() @Inject(TcpTelemetryService) private readonly tcpTelemetryService?: TcpTelemetryService,
    @Optional() @Inject(AuditService) private readonly auditService?: AuditService,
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

    const tcpStatus = this.tcpTelemetryService?.getStatus();
    const tcpEnvEnabled = process.env.TCP_INGEST_ENABLED === 'true';
    const tcpMtlsConfigured = process.env.TCP_INGEST_MTLS_REQUIRED === 'true';
    let tcpIngest: TcpIngestHealthReport;
    let tcpReady = true;
    if (!tcpStatus) {
      tcpIngest = {
        status: 'disabled',
        enabled: tcpEnvEnabled,
        configured: tcpEnvEnabled,
        validated: false,
        active: false,
        verified: false,
        operationallyReady: false,
        policySynchronized: !tcpEnvEnabled,
        listening: false,
        tlsEnabled: false,
        mtlsEnabled: false,
        mtlsConfigured: tcpMtlsConfigured,
        tlsCertExpiresAt: null,
        tlsCertFingerprint256: null,
        lastTlsRotationStatus: 'none',
        lastRestartStatus: 'none',
        lastError: null,
      };
    } else if (!tcpStatus.enabled && !tcpStatus.listening && tcpStatus.state === 'disabled') {
      tcpIngest = {
        status: 'disabled',
        enabled: false,
        configured: false,
        validated: false,
        active: false,
        verified: false,
        operationallyReady: false,
        policySynchronized: true,
        listening: false,
        tlsEnabled: false,
        mtlsEnabled: false,
        mtlsConfigured: tcpStatus.mtlsConfigured,
        tlsCertExpiresAt: null,
        tlsCertFingerprint256: null,
        lastTlsRotationStatus: tcpStatus.lastTlsRotationStatus,
        lastRestartStatus: tcpStatus.lastRestartStatus ?? 'none',
        lastError: tcpStatus.lastError,
      };
    } else if (tcpStatus.listening && tcpStatus.state === 'active') {
      const policySynchronized = !tcpStatus.mtlsConfigured || tcpStatus.mtlsEnabled;
      const certNotExpired =
        !tcpStatus.tlsEnabled ||
        (tcpStatus.tlsCertExpiresAt !== null && Date.parse(tcpStatus.tlsCertExpiresAt) > Date.now());
      const validated = tcpStatus.validated ?? (tcpStatus.lastTlsRotationStatus !== 'failed' && certNotExpired);
      const lastRestartStatus = tcpStatus.lastRestartStatus ?? 'none';
      const verified =
        validated &&
        policySynchronized &&
        certNotExpired &&
        tcpStatus.lastTlsRotationStatus !== 'failed' &&
        (tcpStatus.lastError === null ||
          lastRestartStatus === 'rolled_back' ||
          (lastRestartStatus === 'failed' && tcpStatus.listening));
      const queueHealthyForTcp = queueDriver !== 'bullmq' || redisHealthy;
      const operationallyReady = verified && queueHealthyForTcp;
      if (!policySynchronized || !certNotExpired || !queueHealthyForTcp) {
        tcpReady = false;
      }
      tcpIngest = {
        status: 'active',
        enabled: tcpStatus.enabled,
        configured: tcpStatus.configured,
        validated,
        active: true,
        verified,
        operationallyReady,
        policySynchronized,
        listening: true,
        tlsEnabled: tcpStatus.tlsEnabled,
        mtlsEnabled: tcpStatus.mtlsEnabled,
        mtlsConfigured: tcpStatus.mtlsConfigured,
        tlsCertExpiresAt: tcpStatus.tlsCertExpiresAt,
        tlsCertFingerprint256: tcpStatus.tlsCertFingerprint256,
        lastTlsRotationStatus: tcpStatus.lastTlsRotationStatus,
        lastRestartStatus,
        lastError: !policySynchronized
          ? tcpStatus.lastError ?? 'mTLS required in configuration but listener must be restarted to enforce client certs'
          : !queueHealthyForTcp
            ? tcpStatus.lastError ?? 'TCP telemetry listener active but BullMQ Redis broker is unavailable'
            : tcpStatus.lastError,
      };
    } else {
      tcpReady = false;
      tcpIngest = {
        status: tcpStatus.state === 'restarting' ? 'restarting' : 'unavailable',
        enabled: tcpStatus.enabled,
        configured: tcpStatus.configured,
        validated: tcpStatus.validated ?? false,
        active: false,
        verified: false,
        operationallyReady: false,
        policySynchronized: false,
        listening: tcpStatus.listening,
        tlsEnabled: tcpStatus.tlsEnabled,
        mtlsEnabled: tcpStatus.mtlsEnabled,
        mtlsConfigured: tcpStatus.mtlsConfigured,
        tlsCertExpiresAt: tcpStatus.tlsCertExpiresAt,
        tlsCertFingerprint256: tcpStatus.tlsCertFingerprint256,
        lastTlsRotationStatus: tcpStatus.lastTlsRotationStatus,
        lastRestartStatus: tcpStatus.lastRestartStatus ?? 'none',
        lastError:
          tcpStatus.lastError ??
          (tcpStatus.state === 'restarting'
            ? 'TCP telemetry listener restart in progress'
            : 'TCP telemetry listener is not active'),
      };
    }

    const auditReliability = this.auditService?.getReliabilityStatus();

    return {
      status: dbReady && queueReady && workersReady && storageReady && antivirusReady && tcpReady ? 'ready' : 'degraded',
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
      tcpIngest,
      ...(auditReliability ? { auditReliability } : {}),
      timestamp: new Date().toISOString(),
    };
  }
}
