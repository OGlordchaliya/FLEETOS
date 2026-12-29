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
  listening: boolean;
  state: 'disabled' | 'active' | 'restarting' | 'error';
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
  private boundHost: string | null = null;
  private boundPort: number | null = null;
  private lastError: string | null = null;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(TelemetryProcessorService) private readonly telemetryProcessor: TelemetryProcessorService,
    @Optional() @Inject(TelemetryQueueService) private readonly telemetryQueueService?: TelemetryQueueService,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.TCP_INGEST_ENABLED !== 'true') {
      this.state = 'disabled';
      return;
    }

    let listenerConfig: TcpListenerStartConfig;
    try {
      listenerConfig = this.resolveListenerConfigFromEnv();
    } catch (error) {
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

  async startListener(config: TcpListenerStartConfig): Promise<{ host: string; port: number }> {
    const gateway = new TcpTelemetryGateway({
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

    try {
      const bound = await gateway.listen();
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
   * Option A controlled listener restart for TLS/mTLS enforcement-policy transitions.
   * Validates the replacement TLS configuration BEFORE closing the running secure listener,
   * never falls back to plaintext if replacement fails, and reports failed transitions cleanly.
   */
  async restartListener(nextConfigOverride?: Partial<TcpListenerStartConfig>): Promise<{ host: string; port: number }> {
    const base = this.activeConfig ?? {
      host: this.boundHost ?? '127.0.0.1',
      port: this.boundPort ?? 0,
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
      this.lastError = sanitizeConnectionErrorMessage(error);
      if (!this.gateway) {
        this.state = 'error';
      }
      throw error;
    }

    const previous = this.gateway;
    this.state = 'restarting';
    if (previous) {
      this.gateway = null;
      this.boundHost = null;
      this.boundPort = null;
      await previous.close();
    }

    return this.startListener(candidate);
  }

  /**
   * Option A controlled restart driven by updated `TCP_INGEST_*` environment configuration.
   * Validates replacement env + TLS files before touching the currently running listener.
   */
  async restartFromEnv(): Promise<{ host: string; port: number }> {
    let candidate: TcpListenerStartConfig;
    try {
      candidate = this.resolveListenerConfigFromEnv();
      if (candidate.tls) {
        validateTlsMaterial(candidate.tls);
      }
    } catch (error) {
      this.lastError = sanitizeConnectionErrorMessage(error);
      if (!this.gateway) {
        this.state = 'error';
      }
      throw error;
    }
    return this.restartListener(candidate);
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
    return {
      enabled,
      configured: enabled,
      listening: this.gateway !== null,
      state: this.state,
      host: this.boundHost,
      port: this.boundPort,
      tlsEnabled: tlsMeta.tlsEnabled,
      mtlsEnabled: tlsMeta.mtlsEnabled,
      mtlsConfigured: process.env.TCP_INGEST_MTLS_REQUIRED === 'true',
      tlsCertExpiresAt: tlsMeta.certExpiresAt,
      tlsCertFingerprint256: tlsMeta.certFingerprint256,
      lastTlsRotationStatus: tlsMeta.lastRotationStatus,
      lastClientError: tlsMeta.lastClientError,
      rejectedClientHandshakes: tlsMeta.rejectedClientHandshakes,
      lastError: this.lastError ?? tlsMeta.lastTlsError,
    };
  }

  async onModuleDestroy(): Promise<void> {
    if (!this.gateway) return;
    const active = this.gateway;
    this.gateway = null;
    this.boundHost = null;
    this.boundPort = null;
    this.state = 'disabled';
    await active.close();
  }
}
