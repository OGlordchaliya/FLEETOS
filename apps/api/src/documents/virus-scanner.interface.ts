import { Injectable } from '@nestjs/common';
import { createConnection } from 'node:net';
import { DocumentScanStatus } from '@fleetos/shared-types';
import { MAX_DOCUMENT_BYTES } from './dto/document.dto';

export interface VirusScanResult {
  status: DocumentScanStatus;
  engine: string;
  detail: string;
}

export interface AntivirusHealthReport {
  configured: boolean;
  healthy: boolean;
  status: 'connected' | 'disconnected' | 'not_configured';
  engine: string;
  error?: string;
}

export interface VirusScannerAdapter {
  readonly engineName: string;
  scanBuffer(content: Buffer, filenameHint?: string): Promise<VirusScanResult>;
  checkHealth?(): Promise<AntivirusHealthReport>;
}

const MAX_CLAMAV_RESPONSE_BYTES = 8 * 1024;

function sanitizeClamAvDetail(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

function clampClamAvTimeout(raw: unknown): number {
  const parsed = Number(raw ?? 10_000);
  if (!Number.isFinite(parsed)) return 10_000;
  return Math.min(Math.max(Math.trunc(parsed), 500), 30_000);
}

function resolveValidClamAvPort(raw: unknown): number {
  const parsed = Number(raw ?? 3310);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error('CLAMAV_PORT must be an integer between 1 and 65535.');
  }
  return parsed;
}

/**
 * Fail-closed ClamAV TCP INSTREAM adapter.
 * Requires live ClamAV daemon (`AV_SCANNER=clamav`, `CLAMAV_HOST`, `CLAMAV_PORT`).
 */
export class ClamAvTcpScanner implements VirusScannerAdapter {
  readonly engineName = 'clamav';
  private readonly port: number;
  private readonly timeoutMs: number;

  constructor(
    private readonly host: string,
    port: number,
    timeoutMs = 10_000,
  ) {
    this.port = resolveValidClamAvPort(port);
    this.timeoutMs = clampClamAvTimeout(timeoutMs);
  }

  scanBuffer(content: Buffer): Promise<VirusScanResult> {
    if (!Buffer.isBuffer(content) || content.byteLength > MAX_DOCUMENT_BYTES) {
      return Promise.resolve({
        status: DocumentScanStatus.SCAN_FAILED,
        engine: this.engineName,
        detail: `Payload exceeds maximum scan limit (${MAX_DOCUMENT_BYTES} bytes); file kept quarantined (fail-closed).`,
      });
    }

    return new Promise((resolve) => {
      const socket = createConnection({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;

      const finish = (result: VirusScanResult) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(result);
      };

      socket.setTimeout(this.timeoutMs);
      socket.on('timeout', () => {
        finish({
          status: DocumentScanStatus.SCAN_FAILED,
          engine: this.engineName,
          detail: 'ClamAV scan timed out; file kept quarantined (fail-closed).',
        });
      });
      socket.on('error', () => {
        finish({
          status: DocumentScanStatus.SCAN_FAILED,
          engine: this.engineName,
          detail: 'ClamAV daemon unreachable; file kept quarantined (fail-closed).',
        });
      });
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        const chunkSize = 16 * 1024;
        for (let offset = 0; offset < content.length; offset += chunkSize) {
          const slice = content.subarray(offset, offset + chunkSize);
          const len = Buffer.alloc(4);
          len.writeUInt32BE(slice.length, 0);
          socket.write(len);
          socket.write(slice);
        }
        socket.write(Buffer.alloc(4));
      });
      socket.on('data', (chunk: Buffer) => {
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_CLAMAV_RESPONSE_BYTES) {
          finish({
            status: DocumentScanStatus.SCAN_FAILED,
            engine: this.engineName,
            detail: 'ClamAV response exceeded size cap; file kept quarantined (fail-closed).',
          });
          return;
        }
        chunks.push(chunk);
      });
      socket.on('end', () => {
        const trimmed = sanitizeClamAvDetail(Buffer.concat(chunks).toString('utf8'));
        if (/stream:\s*OK$/i.test(trimmed)) {
          finish({
            status: DocumentScanStatus.CLEAN,
            engine: this.engineName,
            detail: 'ClamAV scan completed cleanly.',
          });
        } else if (/FOUND$/i.test(trimmed)) {
          finish({
            status: DocumentScanStatus.INFECTED,
            engine: this.engineName,
            detail: trimmed.slice(0, 240),
          });
        } else {
          finish({
            status: DocumentScanStatus.SCAN_FAILED,
            engine: this.engineName,
            detail: `Unexpected ClamAV response (${trimmed.slice(0, 120) || 'empty'}); file quarantined.`,
          });
        }
      });
      socket.on('close', () => {
        if (!settled) {
          finish({
            status: DocumentScanStatus.SCAN_FAILED,
            engine: this.engineName,
            detail: 'ClamAV connection closed before completion; file kept quarantined (fail-closed).',
          });
        }
      });
    });
  }

  checkHealth(): Promise<AntivirusHealthReport> {
    return new Promise((resolve) => {
      const socket = createConnection({ host: this.host, port: this.port });
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let settled = false;

      const finish = (report: AntivirusHealthReport) => {
        if (settled) return;
        settled = true;
        socket.destroy();
        resolve(report);
      };

      socket.setTimeout(Math.min(this.timeoutMs, 3_000));
      socket.on('timeout', () => {
        finish({
          configured: true,
          healthy: false,
          status: 'disconnected',
          engine: this.engineName,
          error: 'ClamAV PING timed out',
        });
      });
      socket.on('error', () => {
        finish({
          configured: true,
          healthy: false,
          status: 'disconnected',
          engine: this.engineName,
          error: 'ClamAV daemon unreachable',
        });
      });
      socket.on('connect', () => {
        socket.write('zPING\0');
      });
      socket.on('data', (chunk: Buffer) => {
        totalBytes += chunk.byteLength;
        if (totalBytes > 256) {
          finish({
            configured: true,
            healthy: false,
            status: 'disconnected',
            engine: this.engineName,
            error: 'Unexpected ClamAV PING response size',
          });
          return;
        }
        chunks.push(chunk);
      });
      socket.on('end', () => {
        const reply = sanitizeClamAvDetail(Buffer.concat(chunks).toString('utf8'));
        if (reply.toUpperCase() === 'PONG') {
          finish({
            configured: true,
            healthy: true,
            status: 'connected',
            engine: this.engineName,
          });
          return;
        }
        finish({
          configured: true,
          healthy: false,
          status: 'disconnected',
          engine: this.engineName,
          error: `Unexpected ClamAV PING reply: ${reply.slice(0, 64) || 'empty'}`,
        });
      });
      socket.on('close', () => {
        if (!settled) {
          finish({
            configured: true,
            healthy: false,
            status: 'disconnected',
            engine: this.engineName,
            error: 'ClamAV connection closed before PONG',
          });
        }
      });
    });
  }
}

/**
 * Default fail-closed quarantine scanner when no external AV engine is configured.
 * Unscanned files stay QUARANTINED and are NOT downloadable.
 */
export class DisabledFailClosedScanner implements VirusScannerAdapter {
  readonly engineName = 'none-fail-closed';

  async scanBuffer(): Promise<VirusScanResult> {
    return {
      status: DocumentScanStatus.QUARANTINED,
      engine: this.engineName,
      detail: 'External antivirus scanner is not configured (AV_SCANNER=none). File remains quarantined (fail-closed).',
    };
  }

  async checkHealth(): Promise<AntivirusHealthReport> {
    return {
      configured: false,
      healthy: false,
      status: 'not_configured',
      engine: this.engineName,
    };
  }
}

@Injectable()
export class VirusScannerService {
  private customAdapter: VirusScannerAdapter | null = null;

  setAdapter(adapter: VirusScannerAdapter | null): void {
    this.customAdapter = adapter;
  }

  resolveAdapter(): VirusScannerAdapter {
    if (this.customAdapter) return this.customAdapter;
    const mode = (process.env.AV_SCANNER ?? 'none').trim().toLowerCase();
    if (mode === 'clamav') {
      const host = process.env.CLAMAV_HOST?.trim() || '127.0.0.1';
      const port = resolveValidClamAvPort(process.env.CLAMAV_PORT ?? 3310);
      const timeoutMs = clampClamAvTimeout(process.env.CLAMAV_TIMEOUT_MS);
      return new ClamAvTcpScanner(host, port, timeoutMs);
    }
    return new DisabledFailClosedScanner();
  }

  async scan(content: Buffer, filenameHint?: string): Promise<VirusScanResult> {
    return this.resolveAdapter().scanBuffer(content, filenameHint);
  }

  async checkHealth(): Promise<AntivirusHealthReport> {
    const adapter = this.resolveAdapter();
    if (typeof adapter.checkHealth === 'function') {
      return adapter.checkHealth();
    }
    return {
      configured: true,
      healthy: false,
      status: 'disconnected',
      engine: adapter.engineName,
      error: 'Adapter does not implement health probing',
    };
  }
}
