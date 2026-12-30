import { Logger } from '@nestjs/common';
import { createPrivateKey, X509Certificate } from 'node:crypto';
import { createServer, type Server, type Socket } from 'node:net';
import { createServer as createTlsServer, type Server as TlsServer } from 'node:tls';
import { sanitizeConnectionErrorMessage } from '../../queues/queue.config';
import type { RawTelemetryReading } from './gps-provider-adapter.interface';
import {
  authorizeProtocolDevice,
  BoundedPacketDeduplicator,
  type RegisteredProtocolDevice,
} from './protocol-ingestion.interface';
import {
  buildTeltonikaRecordAck,
  parseTeltonikaImeiHandshake,
  TELTONIKA_MAX_FRAME_BYTES,
  TeltonikaCodec8ProtocolAdapter,
} from './teltonika-codec8.adapter';

export interface TcpTlsConfig {
  key: string | Buffer;
  cert: string | Buffer;
  ca?: string | Buffer;
  requestCert?: boolean;
  minVersion?: 'TLSv1.2' | 'TLSv1.3';
}

export interface TcpTelemetryGatewayOptions {
  host?: string;
  port?: number;
  maxConnections?: number;
  idleTimeoutMs?: number;
  handshakeTimeoutMs?: number;
  maxPacketsPerMinute?: number;
  dedupMaxEntries?: number;
  tls?: TcpTlsConfig;
  onTlsClientError?: (sanitizedReason: string) => void;
  resolveDeviceByImei: (imei: string) => Promise<RegisteredProtocolDevice | null>;
  onVerifiedReadings: (
    device: RegisteredProtocolDevice,
    readings: RawTelemetryReading[],
  ) => Promise<number | void>;
}

export interface ValidatedTlsMetadata {
  validFrom: string;
  validTo: string;
  expiresInDays: number;
  caExpiringSoonDays: number | null;
  certFingerprint256: string;
  certSerialNumber: string;
}

export interface TcpGatewayTlsMetadata {
  tlsEnabled: boolean;
  mtlsEnabled: boolean;
  certExpiresAt: string | null;
  certFingerprint256: string | null;
  lastRotationStatus: 'none' | 'succeeded' | 'failed';
  lastTlsError: string | null;
  lastClientError: string | null;
  rejectedClientHandshakes: number;
}

const MAX_CONSECUTIVE_BAD_FRAMES = 5;

function extractPemCertBlocks(input: string | Buffer): Buffer[] {
  const text = Buffer.isBuffer(input) ? input.toString('utf8') : input;
  const matches = text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g);
  if (matches && matches.length > 0) {
    return matches.map((block) => Buffer.from(block, 'utf8'));
  }
  return [Buffer.isBuffer(input) ? input : Buffer.from(input)];
}

function assertValidX509Window(cert: X509Certificate, label: string): { validFrom: string; validTo: string; expiresInDays: number } {
  const validFromMs = Date.parse(cert.validFrom);
  const validToMs = Date.parse(cert.validTo);
  const nowMs = Date.now();
  if (!Number.isFinite(validFromMs) || !Number.isFinite(validToMs)) {
    throw new Error(`Unable to parse TCP telemetry ${label} validity dates.`);
  }
  if (nowMs < validFromMs || nowMs > validToMs) {
    throw new Error(
      `TCP telemetry ${label} is expired or not yet valid (validTo=${new Date(validToMs).toISOString()}).`,
    );
  }
  const expiresInDays = Math.floor((validToMs - nowMs) / 86_400_000);
  return {
    validFrom: new Date(validFromMs).toISOString(),
    validTo: new Date(validToMs).toISOString(),
    expiresInDays,
  };
}

export function validateTlsMaterial(tls: TcpTlsConfig): ValidatedTlsMetadata {
  if (!tls.key || !tls.cert) {
    throw new Error('TCP TLS configuration requires both key and cert.');
  }
  if (tls.requestCert && !tls.ca) {
    throw new Error('TCP mTLS (requestCert=true) requires a trusted CA bundle (ca).');
  }

  let x509: X509Certificate;
  try {
    x509 = new X509Certificate(tls.cert);
  } catch (err) {
    throw new Error(`Invalid TCP telemetry TLS certificate: ${sanitizeConnectionErrorMessage(err)}`);
  }
  const leafMeta = assertValidX509Window(x509, 'TLS certificate');

  let privateKey: ReturnType<typeof createPrivateKey>;
  try {
    privateKey = createPrivateKey(tls.key);
  } catch (err) {
    throw new Error(`Invalid TCP telemetry TLS private key: ${sanitizeConnectionErrorMessage(err)}`);
  }
  if (!x509.checkPrivateKey(privateKey)) {
    throw new Error('TCP telemetry TLS private key does not match certificate public key.');
  }

  let caExpiringSoonDays: number | null = null;
  if (tls.ca !== undefined) {
    const caBlocks = extractPemCertBlocks(tls.ca);
    if (caBlocks.length === 0 || caBlocks.every((block) => block.byteLength === 0)) {
      throw new Error('TCP telemetry TLS CA bundle cannot be empty.');
    }
    for (const caBlock of caBlocks) {
      let caCert: X509Certificate;
      try {
        caCert = new X509Certificate(caBlock);
      } catch (err) {
        throw new Error(`Invalid TCP telemetry TLS CA certificate: ${sanitizeConnectionErrorMessage(err)}`);
      }
      const caMeta = assertValidX509Window(caCert, 'TLS CA certificate');
      if (caExpiringSoonDays === null || caMeta.expiresInDays < caExpiringSoonDays) {
        caExpiringSoonDays = caMeta.expiresInDays;
      }
    }
  }

  return {
    ...leafMeta,
    caExpiringSoonDays,
    certFingerprint256: x509.fingerprint256,
    certSerialNumber: x509.serialNumber,
  };
}

/**
 * Hardened TCP binary telemetry receiver for Teltonika Codec 8 / 8E devices (D-06).
 * - Disabled by default (never auto-binds unless explicitly started / TCP_INGEST_ENABLED=true).
 * - Enforces maxConnections, idle timeout, 64 KB frame cap, per-socket rate limit, Luhn IMEI handshake,
 *   tenant-authorized device binding, CRC-16/IBM verification, and bounded packet deduplication.
 */
export class TcpTelemetryGateway {
  private readonly logger = new Logger(TcpTelemetryGateway.name);
  private readonly decoder = new TeltonikaCodec8ProtocolAdapter();
  private readonly deduplicator: BoundedPacketDeduplicator;
  private readonly maxConnections: number;
  private readonly idleTimeoutMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly maxPacketsPerMinute: number;
  private readonly activeSockets = new Set<Socket>();
  private readonly inFlightFingerprints = new Set<string>();
  private server: Server | TlsServer | null = null;
  private tlsEnabled = false;
  private mtlsEnabled = false;
  private tlsCertExpiresAt: string | null = null;
  private tlsCertFingerprint256: string | null = null;
  private lastRotationStatus: 'none' | 'succeeded' | 'failed' = 'none';
  private lastTlsError: string | null = null;
  private lastClientError: string | null = null;
  private rejectedClientHandshakes = 0;

  constructor(private readonly options: TcpTelemetryGatewayOptions) {
    this.maxConnections = Math.max(1, Math.min(options.maxConnections ?? 100, 1000));
    this.idleTimeoutMs = Math.max(1_000, Math.min(options.idleTimeoutMs ?? 60_000, 300_000));
    this.handshakeTimeoutMs = Math.max(
      1_000,
      Math.min(options.handshakeTimeoutMs ?? 10_000, this.idleTimeoutMs),
    );
    this.maxPacketsPerMinute = Math.max(1, Math.min(options.maxPacketsPerMinute ?? 120, 1200));
    this.deduplicator = new BoundedPacketDeduplicator(options.dedupMaxEntries ?? 5_000);
  }

  async listen(): Promise<{ host: string; port: number }> {
    if (this.server) {
      const addr = this.server.address();
      if (addr && typeof addr === 'object') {
        return { host: addr.address, port: addr.port };
      }
    }

    const host = this.options.host ?? '127.0.0.1';
    const port = this.options.port ?? 0;

    return new Promise((resolve, reject) => {
      let server: Server | TlsServer;
      try {
        if (this.options.tls) {
          const certMeta = validateTlsMaterial(this.options.tls);
          // mTLS enforcement requires explicit requestCert=true; presence of a CA bundle alone must NEVER imply mTLS.
          const requireClientCert = this.options.tls.requestCert === true;
          if (certMeta.expiresInDays < 30) {
            this.logger.warn(
              `TCP telemetry TLS certificate expires in ${certMeta.expiresInDays} day(s) (${certMeta.validTo}).`,
            );
          }
          if (certMeta.caExpiringSoonDays !== null && certMeta.caExpiringSoonDays < 30) {
            this.logger.warn(
              `TCP telemetry TLS CA certificate expires in ${certMeta.caExpiringSoonDays} day(s).`,
            );
          }
          const tlsServer = createTlsServer(
            {
              key: this.options.tls.key,
              cert: this.options.tls.cert,
              ...(this.options.tls.ca ? { ca: this.options.tls.ca } : {}),
              requestCert: requireClientCert,
              rejectUnauthorized: requireClientCert,
              minVersion: this.options.tls.minVersion ?? 'TLSv1.2',
            },
            (socket) => this.handleConnection(socket),
          );
          tlsServer.on('tlsClientError', (err, tlsSocket) => {
            const rawAuthErr = tlsSocket && 'authorizationError' in tlsSocket ? tlsSocket.authorizationError : null;
            const authReason = rawAuthErr ? String(rawAuthErr) : null;
            const baseReason = sanitizeConnectionErrorMessage(err);
            const combinedReason = authReason && !baseReason.includes(authReason)
              ? `${authReason} (${baseReason})`
              : baseReason;
            this.lastClientError = combinedReason;
            this.rejectedClientHandshakes += 1;
            this.logger.warn(`TCP TLS client handshake rejected: ${combinedReason}`);
            this.options.onTlsClientError?.(combinedReason);
          });
          this.tlsEnabled = true;
          this.mtlsEnabled = requireClientCert;
          this.tlsCertExpiresAt = certMeta.validTo;
          this.tlsCertFingerprint256 = certMeta.certFingerprint256;
          this.lastTlsError = null;
          server = tlsServer;
        } else {
          this.tlsEnabled = false;
          this.mtlsEnabled = false;
          this.tlsCertExpiresAt = null;
          this.tlsCertFingerprint256 = null;
          this.lastTlsError = null;
          server = createServer((socket) => this.handleConnection(socket));
        }
      } catch (err) {
        reject(err);
        return;
      }

      server.maxConnections = this.maxConnections;
      const onStartupError = (err: Error) => {
        reject(err);
      };
      server.once('error', onStartupError);
      server.listen(port, host, () => {
        server.off('error', onStartupError);
        server.on('error', (err) => {
          const msg = sanitizeConnectionErrorMessage(err);
          this.lastTlsError = msg;
          this.logger.warn(`TCP telemetry server runtime error: ${msg}`);
        });
        this.server = server;
        const addr = server.address();
        const boundPort = addr && typeof addr === 'object' ? addr.port : port;
        resolve({ host, port: boundPort });
      });
    });
  }

  getActiveConnectionCount(): number {
    return this.activeSockets.size;
  }

  getTlsMetadata(): TcpGatewayTlsMetadata {
    return {
      tlsEnabled: this.tlsEnabled,
      mtlsEnabled: this.mtlsEnabled,
      certExpiresAt: this.tlsCertExpiresAt,
      certFingerprint256: this.tlsCertFingerprint256,
      lastRotationStatus: this.lastRotationStatus,
      lastTlsError: this.lastTlsError,
      lastClientError: this.lastClientError,
      rejectedClientHandshakes: this.rejectedClientHandshakes,
    };
  }

  /**
   * Option A zero-downtime certificate/CA rotation while client-certificate enforcement policy is unchanged.
   * Node's `tls.Server.setSecureContext()` cannot alter listener `requestCert`/`rejectUnauthorized`; therefore
   * TLS-only <-> mTLS policy transitions are explicitly rejected here and require controlled listener restart.
   */
  reloadTlsCertificates(nextTls: TcpTlsConfig): { validTo: string; fingerprint256: string } {
    if (!this.server || !('setSecureContext' in this.server)) {
      const msg = 'Cannot rotate TLS context on an inactive or plaintext TCP server.';
      this.lastRotationStatus = 'failed';
      this.lastTlsError = msg;
      throw new Error(msg);
    }

    try {
      const nextRequireClientCert = nextTls.requestCert === true;
      if (!this.mtlsEnabled && nextRequireClientCert) {
        throw new Error(
          'Cannot transition a TLS-only listener to mTLS via certificate hot-reload; restart listener with mTLS enabled so requestCert/rejectUnauthorized are enforced.',
        );
      }
      if (this.mtlsEnabled && !nextRequireClientCert) {
        throw new Error(
          'Cannot downgrade active mTLS listener to TLS-only via certificate hot-reload; restart listener explicitly if policy change is intended.',
        );
      }

      const certMeta = validateTlsMaterial(nextTls);
      if (certMeta.expiresInDays < 30) {
        this.logger.warn(
          `Rotated TCP telemetry TLS certificate expires in ${certMeta.expiresInDays} day(s) (${certMeta.validTo}).`,
        );
      }
      if (certMeta.caExpiringSoonDays !== null && certMeta.caExpiringSoonDays < 30) {
        this.logger.warn(
          `Rotated TCP telemetry TLS CA certificate expires in ${certMeta.caExpiringSoonDays} day(s).`,
        );
      }

      this.server.setSecureContext({
        key: nextTls.key,
        cert: nextTls.cert,
        ...(nextTls.ca ? { ca: nextTls.ca } : {}),
        minVersion: nextTls.minVersion ?? 'TLSv1.2',
      });

      this.tlsEnabled = true;
      this.tlsCertExpiresAt = certMeta.validTo;
      this.tlsCertFingerprint256 = certMeta.certFingerprint256;
      this.lastRotationStatus = 'succeeded';
      this.lastTlsError = null;
      return {
        validTo: certMeta.validTo,
        fingerprint256: certMeta.certFingerprint256,
      };
    } catch (err) {
      this.lastRotationStatus = 'failed';
      this.lastTlsError = sanitizeConnectionErrorMessage(err);
      throw err;
    }
  }

  async close(options?: { drainTimeoutMs?: number }): Promise<void> {
    const drainTimeoutMs = Math.max(0, Math.min(options?.drainTimeoutMs ?? 150, 5_000));
    this.tlsEnabled = false;
    this.mtlsEnabled = false;
    this.tlsCertExpiresAt = null;
    this.tlsCertFingerprint256 = null;

    const srv = this.server;
    this.server = null;
    if (!srv) {
      for (const sock of this.activeSockets) {
        sock.destroy();
      }
      this.activeSockets.clear();
      return;
    }

    // Stop accepting new connections immediately while giving in-flight frames a brief bounded drain window.
    const serverClosedPromise = new Promise<void>((resolve, reject) => {
      srv.close((err) => {
        if (err && (err as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
          reject(err);
          return;
        }
        resolve();
      });
    });

    if (this.activeSockets.size > 0) {
      for (const sock of this.activeSockets) {
        if (drainTimeoutMs > 0) {
          sock.end();
        } else {
          sock.destroy();
        }
      }

      if (drainTimeoutMs > 0 && this.activeSockets.size > 0) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          serverClosedPromise.catch(() => undefined),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, drainTimeoutMs);
            timer.unref?.();
          }),
        ]);
        if (timer) {
          clearTimeout(timer);
        }
      }

      for (const sock of this.activeSockets) {
        if (!sock.destroyed) {
          sock.destroy();
        }
      }
      this.activeSockets.clear();
    }

    await serverClosedPromise;
  }

  private handleConnection(socket: Socket): void {
    if (this.activeSockets.size >= this.maxConnections) {
      socket.destroy();
      return;
    }

    this.activeSockets.add(socket);
    socket.setTimeout(this.handshakeTimeoutMs);

    let buffer: Buffer = Buffer.alloc(0);
    let authenticatedDevice: RegisteredProtocolDevice | null = null;
    let processing = false;
    let windowStartMs = Date.now();
    let packetsInWindow = 0;
    let consecutiveBadFrames = 0;

    const cleanup = () => {
      this.activeSockets.delete(socket);
    };
    socket.on('close', cleanup);
    socket.on('timeout', () => socket.destroy());
    socket.on('error', (err) => {
      this.logger.warn(`TCP telemetry socket error: ${sanitizeConnectionErrorMessage(err)}`);
      socket.destroy();
    });

    const safeWrite = (chunk: Buffer): boolean => {
      if (socket.destroyed || !socket.writable || socket.writableEnded) {
        return false;
      }
      return socket.write(chunk);
    };

    const drainBuffer = async (): Promise<void> => {
      if (processing) return;
      processing = true;
      try {
        while (!socket.destroyed && buffer.byteLength > 0) {
          if (!authenticatedDevice) {
            let handshake: { imei: string; bytesConsumed: number } | null;
            try {
              handshake = parseTeltonikaImeiHandshake(buffer);
            } catch {
              safeWrite(Buffer.from([0x00]));
              socket.end();
              return;
            }
            if (!handshake) return;
            buffer = buffer.subarray(handshake.bytesConsumed);

            let candidate: RegisteredProtocolDevice | null = null;
            try {
              candidate = await this.options.resolveDeviceByImei(handshake.imei);
            } catch (error) {
              this.logger.warn(
                `TCP IMEI lookup failed: ${sanitizeConnectionErrorMessage(error)}`,
              );
              safeWrite(Buffer.from([0x00]));
              socket.end();
              return;
            }
            if (!candidate) {
              safeWrite(Buffer.from([0x00]));
              socket.end();
              return;
            }
            try {
              authenticatedDevice = authorizeProtocolDevice(
                candidate,
                candidate.organizationId,
                'TCP',
                candidate.deviceIdentifier,
                candidate.deviceIdentifier,
              );
            } catch {
              safeWrite(Buffer.from([0x00]));
              socket.end();
              return;
            }
            socket.setTimeout(this.idleTimeoutMs);
            safeWrite(Buffer.from([0x01]));
            continue;
          }

          if (buffer.byteLength < 4) return;
          if (buffer.readUInt32BE(0) !== 0x00000000) {
            this.logger.warn(
              `Closing TCP connection for device ${authenticatedDevice.deviceIdentifier}: invalid preamble.`,
            );
            socket.destroy();
            return;
          }
          if (buffer.byteLength < 8) return;
          const dataLen = buffer.readUInt32BE(4);
          if (dataLen < 3 || dataLen > TELTONIKA_MAX_FRAME_BYTES) {
            socket.destroy();
            return;
          }
          const frameLen = 8 + dataLen + 4;
          if (buffer.byteLength < frameLen) return;

          const nowMs = Date.now();
          if (nowMs - windowStartMs >= 60_000) {
            windowStartMs = nowMs;
            packetsInWindow = 0;
          }
          packetsInWindow += 1;
          if (packetsInWindow > this.maxPacketsPerMinute) {
            socket.destroy();
            return;
          }

          const frameBytes = buffer.subarray(0, frameLen);
          buffer = buffer.subarray(frameLen);

          try {
            const decoded = this.decoder.decodePacket({
              transport: 'TCP',
              rawPayload: frameBytes,
              receivedAt: new Date(nowMs),
              remoteAddress: socket.remoteAddress,
              authenticatedDeviceIdentifier: authenticatedDevice.deviceIdentifier,
            });

            if (decoded.rejectedReasons.length > 0) {
              this.logger.warn(
                `Partial Teltonika frame for device ${authenticatedDevice.deviceIdentifier} dropped ${decoded.rejectedReasons.length} invalid record(s): ${decoded.rejectedReasons.join(', ')}`,
              );
            }

            const dedupKey = `${authenticatedDevice.organizationId}:${authenticatedDevice.deviceIdentifier}:${decoded.packetFingerprint}`;
            const alreadyCommitted = this.deduplicator.has(
              authenticatedDevice.organizationId,
              authenticatedDevice.deviceIdentifier,
              decoded.packetFingerprint,
            );
            if (!alreadyCommitted) {
              if (this.inFlightFingerprints.has(dedupKey)) {
                // Concurrent duplicate retry while durability write is in flight: ACK 0 so sender retries
                // rather than falsely acknowledging before commit/enqueue completes.
                safeWrite(buildTeltonikaRecordAck(0));
                continue;
              }
              this.inFlightFingerprints.add(dedupKey);
              let persistedOrDuplicateCount = decoded.readings.length;
              try {
                const outcome = await this.options.onVerifiedReadings(
                  authenticatedDevice,
                  decoded.readings,
                );
                if (typeof outcome === 'number' && Number.isFinite(outcome)) {
                  persistedOrDuplicateCount = Math.max(
                    0,
                    Math.min(Math.trunc(outcome), decoded.readings.length),
                  );
                }
                // Mark duplicate STRICTLY AFTER full durable persistence or queue enqueue succeeds (C/D P0 invariant).
                if (persistedOrDuplicateCount === decoded.readings.length) {
                  this.deduplicator.mark(
                    authenticatedDevice.organizationId,
                    authenticatedDevice.deviceIdentifier,
                    decoded.packetFingerprint,
                    nowMs,
                  );
                }
              } finally {
                this.inFlightFingerprints.delete(dedupKey);
              }

              safeWrite(buildTeltonikaRecordAck(persistedOrDuplicateCount));
              consecutiveBadFrames = 0;
              continue;
            }

            consecutiveBadFrames = 0;
            safeWrite(buildTeltonikaRecordAck(decoded.readings.length));
          } catch (error) {
            consecutiveBadFrames += 1;
            this.logger.warn(
              `Rejected or deferred Teltonika frame from device ${authenticatedDevice.deviceIdentifier}: ${sanitizeConnectionErrorMessage(error)}`,
            );
            safeWrite(buildTeltonikaRecordAck(0));
            if (consecutiveBadFrames >= MAX_CONSECUTIVE_BAD_FRAMES) {
              this.logger.warn(
                `Closing TCP connection for device ${authenticatedDevice.deviceIdentifier}: exceeded ${MAX_CONSECUTIVE_BAD_FRAMES} consecutive malformed/failed frames.`,
              );
              socket.destroy();
              return;
            }
          }
        }
      } finally {
        processing = false;
      }
    };

    socket.on('data', (chunk: Buffer) => {
      if (buffer.byteLength + chunk.byteLength > TELTONIKA_MAX_FRAME_BYTES * 2) {
        socket.destroy();
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);
      void drainBuffer();
    });
  }
}
