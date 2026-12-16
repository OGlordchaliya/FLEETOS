import { Injectable } from '@nestjs/common';
import { createConnection } from 'node:net';
import { DocumentScanStatus } from '@fleetos/shared-types';

export interface VirusScanResult {
  status: DocumentScanStatus;
  engine: string;
  detail: string;
}

export interface VirusScannerAdapter {
  readonly engineName: string;
  scanBuffer(content: Buffer, filenameHint?: string): Promise<VirusScanResult>;
}

/**
 * Fail-closed ClamAV TCP INSTREAM adapter.
 * Requires live ClamAV daemon (`AV_SCANNER=clamav`, `CLAMAV_HOST`, `CLAMAV_PORT`).
 */
export class ClamAvTcpScanner implements VirusScannerAdapter {
  readonly engineName = 'clamav';

  constructor(
    private readonly host: string,
    private readonly port: number,
    private readonly timeoutMs = 10_000,
  ) {}

  scanBuffer(content: Buffer): Promise<VirusScanResult> {
    return new Promise((resolve) => {
      const socket = createConnection({ host: this.host, port: this.port });
      let response = '';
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
      socket.on('data', (chunk) => {
        response += chunk.toString('utf8');
      });
      socket.on('end', () => {
        const trimmed = response.replace(/\0/g, '').trim();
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
      const port = Number(process.env.CLAMAV_PORT ?? 3310);
      return new ClamAvTcpScanner(host, Number.isFinite(port) ? port : 3310);
    }
    return new DisabledFailClosedScanner();
  }

  async scan(content: Buffer, filenameHint?: string): Promise<VirusScanResult> {
    return this.resolveAdapter().scanBuffer(content, filenameHint);
  }
}
