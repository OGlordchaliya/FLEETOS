import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { IngestProtocol } from '@fleetos/shared-types';
import { PrismaService } from '../prisma/prisma.service';
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';
import { TelemetryQueueService } from '../queues/telemetry-queue.service';
import {
  TcpTelemetryGateway,
  type TcpTlsConfig,
  validateTlsMaterial,
} from './adapters/tcp-telemetry-gateway';
import type { RegisteredProtocolDevice } from './adapters/protocol-ingestion.interface';
import { TelemetryProcessorService } from './telemetry-processor.service';

export interface TcpListenerStartConfig {
  host: string;
  port: number;
  maxConnections?: number;
  idleTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  maxPacketsPerMinute?: number;
  onTlsClientError?: (sanitizedReason: string) => void;
  tls?: TcpTlsConfig;
}

export interface TcpTelemetryServiceStatus {
  enabled: boolean;
  configured: boolean;
  validated: boolean;
  active: boolean;
  operationallyReady: boolean;
  listening: boolean;
  state: 'disabled' | 'active' | 'restarting' | 'error';
  restartInProgress: boolean;
  lastRestartStatus: 'none' | 'succeeded' | 'rolled_back' | 'failed';
  restartCount: number;
  activeConnections: number;
  host: string | null;
  port: number | null;
  tlsEnabled: boolean;
  mtlsEnabled: boolean;
  mtlsConfigured: boolean;
  tlsCertExpiresAt: string | null;
  tlsCertFingerprint256: string | null;
  lastTlsRotationStatus: 'none' | 'succeeded' | 'failed';
  lastClientError: string | null;
  rejectedClientHandshakes: number;
  lastError: string | null;
}

/**
 * Production NestJS host binding TcpTelemetryGateway (D-06) into GpsModule.
 * Disabled by default (`TCP_INGEST_ENABLED=true` required) so API-only pods never expose an unexpected TCP listener.
 * Routes decoded Teltonika Codec 8/8E readings durably through BullMQ (when enabled) or transactional PostgreSQL RLS ingestion.
 */
@Injectable()
export class TcpTelemetryService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TcpTelemetryService.name);
  private gateway: TcpTelemetryGateway | null = null;
  private activeConfig: TcpListenerStartConfig | null = null;
  private state: 'disabled' | 'active' | 'restarting' | 'error' = 'disabled';
  private validated = false;
  private restartInFlight = false;
  private shuttingDown = false;
  private activeRestartPromise: Promise<{ host: string; port: number }> | null = null;
  private lastRestartStatus: 'none' | 'succeeded' | 'rolled_back' | 'failed' = 'none';
  private restartCount = 0;
  private boundHost: string | null = null;
  private boundPort: number | null = null;
  private lastError: string | null = null;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TelemetryProcessorService) private readonly telemetryProcessor: TelemetryProcessorService,
    @Optional() @Inject(TelemetryQueueService) private readonly telemetryQueueService?: TelemetryQueueService,
  ) {}

  async onModuleInit(): Promise<void> {
    this.shuttingDown = false;
    if (process.env.TCP_INGEST_ENABLED !== 'true') {
      this.state = 'disabled';
      this.validated = false;
      return;
    }

    let listenerConfig: TcpListenerStartConfig;
    try {
      listenerConfig = this.resolveListenerConfigFromEnv();
      if (listenerConfig.tls) {
        validateTlsMaterial(listenerConfig.tls);
      }
      this.validated = true;
    } catch (error) {
      this.validated = false;
      this.state = 'error';
      this.lastError = sanitizeConnectionErrorMessage(error);
      throw error;
    }

    await this.startListener(listenerConfig);
  }

  private resolveListenerConfigFromEnv(): TcpListenerStartConfig {
    const host = process.env.TCP_INGEST_HOST?.trim() || '127.0.0.1';
    const isProd = (process.env.NODE_ENV ?? '').toLowerCase() === 'production';
    const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
    const tlsConfig = this.loadTlsConfigFromEnv();
    if (
      isProd &&
      !isLoopback &&
      !tlsConfig &&
      process.env.TCP_INGEST_TLS_TERMINATED_EXPLICITLY !== 'true'
    ) {
      throw new Error(
        'Refusing to bind non-loopback raw TCP telemetry listener in production without native TLS (TCP_INGEST_TLS_CERT_PATH + TCP_INGEST_TLS_KEY_PATH) or TCP_INGEST_TLS_TERMINATED_EXPLICITLY=true (terminate TLS/mTLS or run behind private APN/VPN).',
      );
    }
    if (isProd && !isLoopback && !tlsConfig && process.env.TCP_INGEST_TLS_TERMINATED_EXPLICITLY === 'true') {
      this.logger.warn(
        'TCP_INGEST_TLS_TERMINATED_EXPLICITLY=true acknowledges external TLS/mTLS/APN/VPN protection; it does NOT enable encryption inside FleetOS itself.',
      );
    }
    const parsedPort = Number(process.env.TCP_INGEST_PORT ?? 5027);
    const port = Number.isFinite(parsedPort) ? Math.min(Math.max(Math.trunc(parsedPort), 0), 65535) : 5027;
    const parsedMaxConns = Number(process.env.TCP_INGEST_MAX_CONNECTIONS ?? 100);
    const maxConnections = Number.isFinite(parsedMaxConns) ? Math.min(Math.max(Math.trunc(parsedMaxConns), 1), 1000) : 100;
    const parsedHandshakeMs = Number(process.env.TCP_INGEST_HANDSHAKE_TIMEOUT_MS ?? 10_000);
    const handshakeTimeoutMs = Number.isFinite(parsedHandshakeMs)
      ? Math.min(Math.max(Math.trunc(parsedHandshakeMs), 1_000), 60_000)
      : 10_000;
    const parsedIdleMs = Number(process.env.TCP_INGEST_IDLE_TIMEOUT_MS ?? 60_000);
    const idleTimeoutMs = Number.isFinite(parsedIdleMs)
      ? Math.min(Math.max(Math.trunc(parsedIdleMs), 5_000), 300_000)
      : 60_000;
    const parsedRate = Number(process.env.TCP_INGEST_MAX_PACKETS_PER_MINUTE ?? 120);
    const maxPacketsPerMinute = Number.isFinite(parsedRate)
      ? Math.min(Math.max(Math.trunc(parsedRate), 1), 1200)
      : 120;

    return {
      host,
      port,
      maxConnections,
      handshakeTimeoutMs,
      idleTimeoutMs,
      maxPacketsPerMinute,
      ...(tlsConfig ? { tls: tlsConfig } : {}),
    };
  }

  private loadTlsConfigFromEnv(): TcpTlsConfig | null {
    const certPath = process.env.TCP_INGEST_TLS_CERT_PATH?.trim();
    const keyPath = process.env.TCP_INGEST_TLS_KEY_PATH?.trim();
    const caPath = process.env.TCP_INGEST_TLS_CA_PATH?.trim();
    const mtlsRequired = process.env.TCP_INGEST_MTLS_REQUIRED === 'true';

    if (!certPath && !keyPath) {
      if (mtlsRequired || caPath) {
        throw new Error(
          'TCP_INGEST_MTLS_REQUIRED / TCP_INGEST_TLS_CA_PATH require both TCP_INGEST_TLS_CERT_PATH and TCP_INGEST_TLS_KEY_PATH.',
        );
      }
      return null;
    }
    if (!certPath || !keyPath) {
      throw new Error(
        'Both TCP_INGEST_TLS_CERT_PATH and TCP_INGEST_TLS_KEY_PATH must be provided together.',
      );
    }
    if (mtlsRequired && !caPath) {
      throw new Error('TCP_INGEST_MTLS_REQUIRED=true requires TCP_INGEST_TLS_CA_PATH.');
    }

    try {
      return {
        cert: readFileSync(certPath),
        key: readFileSync(keyPath),
        ...(caPath ? { ca: readFileSync(caPath) } : {}),
        // mTLS enforcement requires explicit TCP_INGEST_MTLS_REQUIRED=true; CA presence alone must NOT enable mTLS.
        requestCert: mtlsRequired,
        minVersion: 'TLSv1.2',
      };
    } catch (error) {
      throw new Error(
        `Failed to read TCP telemetry TLS material: ${sanitizeConnectionErrorMessage(error)}`,
      );
    }
  }

  private createGateway(config: TcpListenerStartConfig): TcpTelemetryGateway {
    return new TcpTelemetryGateway({
      host: config.host,
      port: config.port,
      maxConnections: config.maxConnections,
      idleTimeoutMs: config.idleTimeoutMs,
      handshakeTimeoutMs: config.handshakeTimeoutMs,
      maxPacketsPerMinute: config.maxPacketsPerMinute,
      ...(config.onTlsClientError ? { onTlsClientError: config.onTlsClientError } : {}),
      ...(config.tls ? { tls: config.tls } : {}),
      resolveDeviceByImei: async (imei): Promise<RegisteredProtocolDevice | null> => {
        const record = await this.prisma.resolveTcpDeviceByImei(imei);
        if (!record) return null;
        return {
          id: record.id,
          organizationId: record.organizationId,
          integrationConfigId: record.integrationConfigId,
          deviceIdentifier: record.deviceIdentifier,
          vehicleId: record.vehicleId,
          status: 'ACTIVE',
          allowedProtocols: ['TCP'],
        };
      },
      onVerifiedReadings: async (device, readings): Promise<number> => {
        if (readings.length === 0) return 0;
        // Refresh pairing once if device connected before being paired in the UI.
        if (!device.vehicleId) {
          const refreshed = await this.prisma.resolveTcpDeviceByImei(device.deviceIdentifier);
          if (refreshed?.vehicleId && refreshed.organizationId === device.organizationId) {
            device.vehicleId = refreshed.vehicleId;
          }
        }
        // Never acknowledge or enqueue telemetry for unpaired devices without an active vehicle link.
        if (!device.vehicleId) {
          this.logger.warn(
            `Deferring TCP telemetry ACK (ACK=0) for unpaired device ${device.deviceIdentifier} org=${device.organizationId}.`,
          );
          return 0;
        }
        const useAsyncQueue = Boolean(this.telemetryQueueService?.isAsyncIngestionEnabled());
        if (useAsyncQueue && this.telemetryQueueService) {
          await this.telemetryQueueService.enqueueTelemetryBatch({
            organizationId: device.organizationId,
            integrationConfigId: device.integrationConfigId,
            ingestProtocol: IngestProtocol.TCP_GATEWAY,
            readings,
            queuedAt: new Date().toISOString(),
          });
          return readings.length;
        }

        const outcome = await this.telemetryProcessor.processReadings(
          device.organizationId,
          device.integrationConfigId,
          readings,
        );
        return outcome.accepted + outcome.duplicates;
      },
    });
  }

  async startListener(config: TcpListenerStartConfig): Promise<{ host: string; port: number }> {
    if (this.shuttingDown) {
      throw new Error('Cannot start TCP telemetry listener while service is shutting down.');
    }
    if (this.gateway && this.state === 'active') {
      throw new Error('TCP telemetry listener is already active; use restartListener().');
    }
    if (config.tls) {
      validateTlsMaterial(config.tls);
    }
    this.validated = true;

    const gateway = this.createGateway(config);
    try {
      const bound = await gateway.listen();
      if (this.shuttingDown) {
        await gateway.close({ drainTimeoutMs: 0 }).catch(() => undefined);
        this.state = 'disabled';
        throw new Error('TCP telemetry listener start aborted during application shutdown.');
      }
      this.gateway = gateway;
      this.activeConfig = config;
      this.boundHost = bound.host;
      this.boundPort = bound.port;
      this.state = 'active';
      this.lastError = null;
      this.logger.log(`TCP telemetry listener active on ${bound.host}:${bound.port}`);
      return bound;
    } catch (error) {
      this.gateway = null;
      this.boundHost = null;
      this.boundPort = null;
      this.state = 'error';
      this.lastError = sanitizeConnectionErrorMessage(error);
      this.logger.error(
        `Failed to start TCP telemetry listener: ${this.lastError}`,
      );
      throw error;
    }
  }

  /**
   * Reloads TCP TLS/mTLS key, cert, and CA material from configured environment paths without dropping the socket.
   * Refuses TLS enforcement policy transitions (TLS-only <-> mTLS); use `restartListener()` / `restartFromEnv()` instead.
   */
  reloadTlsCertificates(): { validTo: string; fingerprint256: string } {
    if (!this.gateway) {
      const msg = 'Cannot reload TCP TLS certificates: listener is not running.';
      this.lastError = msg;
      throw new Error(msg);
    }
    try {
      const tlsConfig = this.loadTlsConfigFromEnv();
      if (!tlsConfig) {
        throw new Error(
          'Cannot reload TCP TLS certificates: TCP_INGEST_TLS_CERT_PATH and TCP_INGEST_TLS_KEY_PATH are not set.',
        );
      }
      const rotated = this.gateway.reloadTlsCertificates(tlsConfig);
      this.lastError = null;
      return rotated;
    } catch (error) {
      this.lastError = sanitizeConnectionErrorMessage(error);
      throw error;
    }
  }

  /**
   * Serialized controlled restart for TLS/mTLS policy transitions (`AUDIT-NEW-36`):
   * 1. Pre-validates replacement config + TLS material before modifying any active listener.
   * 2. Rejects overlapping concurrent restarts and aborts safely on application shutdown.
   * 3. Uses pre-bind overlap (`listen()` replacement before closing prior listener) when target
   *    address/port differs or `port === 0`, preserving the active listener with zero drop if bind fails.
   * 4. On same fixed `host:port` where socket rebind is mutually exclusive, drains/closes prior
   *    listener cleanly and attempts automatic rollback to `previousConfig` if replacement bind fails.
   */
  async restartListener(
    nextConfigOverride?: Partial<TcpListenerStartConfig>,
    options?: { drainTimeoutMs?: number },
  ): Promise<{ host: string; port: number }> {
    if (this.shuttingDown) {
      throw new Error('Cannot restart TCP telemetry listener while service is shutting down.');
    }
    if (this.restartInFlight) {
      throw new Error('TCP telemetry listener restart already in progress.');
    }

    const previous = this.gateway;
    const previousConfig = this.activeConfig;
    const previousHost = this.boundHost;
    const previousPort = this.boundPort;
    const base = previousConfig ?? {
      host: previousHost ?? '127.0.0.1',
      port: previousPort ?? 0,
    };
    const candidate: TcpListenerStartConfig = {
      ...base,
      ...nextConfigOverride,
      host: nextConfigOverride?.host ?? base.host,
      port: nextConfigOverride?.port ?? base.port,
    };

    try {
      if (candidate.tls) {
        validateTlsMaterial(candidate.tls);
      }
    } catch (error) {
      this.lastRestartStatus = 'failed';
      this.lastError = sanitizeConnectionErrorMessage(error);
      if (!this.gateway) {
        this.validated = false;
        this.state = 'error';
      }
      throw error;
    }

    this.restartInFlight = true;
    const restartPromise = this.executeRestartTransition(
      candidate,
      previous,
      previousConfig,
      previousHost,
      previousPort,
      options?.drainTimeoutMs ?? 150,
    );
    this.activeRestartPromise = restartPromise;
    try {
      return await restartPromise;
    } finally {
      this.restartInFlight = false;
      if (this.activeRestartPromise === restartPromise) {
        this.activeRestartPromise = null;
      }
    }
  }

  private async executeRestartTransition(
    candidate: TcpListenerStartConfig,
    previous: TcpTelemetryGateway | null,
    previousConfig: TcpListenerStartConfig | null,
    previousHost: string | null,
    previousPort: number | null,
    drainTimeoutMs: number,
  ): Promise<{ host: string; port: number }> {
    const canPreBindOverlap = Boolean(
      previous &&
        (candidate.port === 0 ||
          candidate.host !== previousHost ||
          candidate.port !== previousPort),
    );

    this.state = 'restarting';

    if (canPreBindOverlap && previous) {
      const replacement = this.createGateway(candidate);
      let bound: { host: string; port: number };
      try {
        bound = await replacement.listen();
      } catch (error) {
        await replacement.close({ drainTimeoutMs: 0 }).catch(() => undefined);
        const msg = sanitizeConnectionErrorMessage(error);
        this.lastRestartStatus = 'failed';
        this.lastError = msg;
        if (!this.shuttingDown) {
          this.state = 'active';
          this.validated = true;
        } else {
          this.gateway = null;
          this.boundHost = null;
          this.boundPort = null;
          this.state = 'disabled';
          await previous.close({ drainTimeoutMs: 0 }).catch(() => undefined);
        }
        throw error;
      }

      if (this.shuttingDown) {
        await replacement.close({ drainTimeoutMs: 0 }).catch(() => undefined);
        await previous.close({ drainTimeoutMs: 0 }).catch(() => undefined);
        this.gateway = null;
        this.boundHost = null;
        this.boundPort = null;
        this.state = 'disabled';
        throw new Error('TCP telemetry listener restart aborted during application shutdown.');
      }

      this.gateway = replacement;
      this.activeConfig = candidate;
      this.boundHost = bound.host;
      this.boundPort = bound.port;
      this.state = 'active';
      this.validated = true;
      this.lastRestartStatus = 'succeeded';
      this.restartCount += 1;
      this.lastError = null;
      this.logger.log(`TCP telemetry listener restarted via overlap bind on ${bound.host}:${bound.port}`);

      try {
        await previous.close({ drainTimeoutMs });
      } catch (closeErr) {
        this.logger.warn(
          `Previous TCP telemetry listener closed with error after overlap swap: ${sanitizeConnectionErrorMessage(closeErr)}`,
        );
      }
      return bound;
    }

    if (previous) {
      this.gateway = null;
      this.boundHost = null;
      this.boundPort = null;
      try {
        await previous.close({ drainTimeoutMs });
      } catch (closeErr) {
        this.validated = false;
        this.state = 'error';
        this.lastRestartStatus = 'failed';
        this.lastError = `Failed to close previous TCP telemetry listener: ${sanitizeConnectionErrorMessage(closeErr)}`;
        throw closeErr;
      }
    }

    if (this.shuttingDown) {
      this.state = 'disabled';
      throw new Error('TCP telemetry listener restart aborted during application shutdown.');
    }

    try {
      const bound = await this.startListener(candidate);
      this.lastRestartStatus = 'succeeded';
      this.restartCount += 1;
      return bound;
    } catch (startErr) {
      const startMsg = sanitizeConnectionErrorMessage(startErr);
      if (previous && previousConfig && !this.shuttingDown) {
        try {
          const rollbackGateway = this.createGateway(previousConfig);
          const restored = await rollbackGateway.listen();
          this.gateway = rollbackGateway;
          this.activeConfig = previousConfig;
          this.boundHost = restored.host;
          this.boundPort = restored.port;
          this.state = 'active';
          this.validated = true;
          this.lastRestartStatus = 'rolled_back';
          this.lastError = `Restart failed (${startMsg}); rolled back to previous secure listener.`;
          this.logger.warn(this.lastError);
        } catch (rollbackErr) {
          this.gateway = null;
          this.boundHost = null;
          this.boundPort = null;
          this.validated = false;
          this.state = 'error';
          this.lastRestartStatus = 'failed';
          this.lastError = `Restart failed (${startMsg}); rollback also failed (${sanitizeConnectionErrorMessage(rollbackErr)}).`;
        }
      } else {
        this.validated = false;
        this.lastRestartStatus = 'failed';
        this.lastError = startMsg;
      }
      throw startErr;
    }
  }

  /**
   * Controlled restart driven by updated `TCP_INGEST_*` environment configuration.
   * Validates replacement env + TLS files before touching the currently running listener.
   */
  async restartFromEnv(options?: { drainTimeoutMs?: number }): Promise<{ host: string; port: number }> {
    if (this.shuttingDown) {
      throw new Error('Cannot restart TCP telemetry listener while service is shutting down.');
    }
    if (this.restartInFlight) {
      throw new Error('TCP telemetry listener restart already in progress.');
    }

    let candidate: TcpListenerStartConfig;
    try {
      candidate = this.resolveListenerConfigFromEnv();
      if (candidate.tls) {
        validateTlsMaterial(candidate.tls);
      }
    } catch (error) {
      this.lastRestartStatus = 'failed';
      this.lastError = sanitizeConnectionErrorMessage(error);
      if (!this.gateway) {
        this.validated = false;
        this.state = 'error';
      }
      throw error;
    }
    return this.restartListener(candidate, options);
  }

  getStatus(): TcpTelemetryServiceStatus {
    const tlsMeta = this.gateway?.getTlsMetadata() ?? {
      tlsEnabled: false,
      mtlsEnabled: false,
      certExpiresAt: null,
      certFingerprint256: null,
      lastRotationStatus: 'none' as const,
      lastTlsError: null,
      lastClientError: null,
      rejectedClientHandshakes: 0,
    };
    const enabled = process.env.TCP_INGEST_ENABLED === 'true';
    const listening = this.gateway !== null;
    const active = listening && this.state === 'active';
    const mtlsConfigured = process.env.TCP_INGEST_MTLS_REQUIRED === 'true';
    const policySynchronized = !mtlsConfigured || tlsMeta.mtlsEnabled;
    const certNotExpired =
      !tlsMeta.tlsEnabled ||
      (tlsMeta.certExpiresAt !== null && Date.parse(tlsMeta.certExpiresAt) > Date.now());
    const operationallyReady =
      active &&
      this.validated &&
      policySynchronized &&
      certNotExpired &&
      tlsMeta.lastRotationStatus !== 'failed';

    return {
      enabled,
      configured: enabled,
      validated: this.validated,
      active,
      operationallyReady,
      listening,
      state: this.state,
      restartInProgress: this.restartInFlight,
      lastRestartStatus: this.lastRestartStatus,
      restartCount: this.restartCount,
      activeConnections: this.gateway?.getActiveConnectionCount() ?? 0,
      host: this.boundHost,
      port: this.boundPort,
      tlsEnabled: tlsMeta.tlsEnabled,
      mtlsEnabled: tlsMeta.mtlsEnabled,
      mtlsConfigured,
      tlsCertExpiresAt: tlsMeta.certExpiresAt,
      tlsCertFingerprint256: tlsMeta.certFingerprint256,
      lastTlsRotationStatus: tlsMeta.lastRotationStatus,
      lastClientError: tlsMeta.lastClientError,
      rejectedClientHandshakes: tlsMeta.rejectedClientHandshakes,
      lastError: this.lastError ?? tlsMeta.lastTlsError,
    };
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.activeRestartPromise) {
      await Promise.allSettled([this.activeRestartPromise]);
    }
    if (!this.gateway) {
      this.state = 'disabled';
      return;
    }
    const active = this.gateway;
    this.gateway = null;
    this.boundHost = null;
    this.boundPort = null;
    this.state = 'disabled';
    await active.close();
  }
}
