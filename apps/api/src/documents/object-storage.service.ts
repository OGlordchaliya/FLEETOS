import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, createHmac } from 'node:crypto';
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';

export interface ObjectStorageConfig {
  endpoint: string | null;
  region: string;
  bucket: string | null;
  accessKeyId: string | null;
  secretAccessKey: string | null;
  forcePathStyle: boolean;
  timeoutMs: number;
}

export interface StorageHealthReport {
  configured: boolean;
  healthy: boolean;
  status: 'connected' | 'disconnected' | 'not_configured';
  bucket: string | null;
  error?: string;
}

export interface PutObjectResult {
  bucket: string;
  storageKey: string;
  sha256Hex: string;
  sizeBytes: number;
}

export interface HeadObjectResult {
  exists: boolean;
  sizeBytes?: number;
  contentType?: string;
}

const MAX_PRESIGN_SECONDS = 900;
const MIN_PRESIGN_SECONDS = 30;
const DEFAULT_PRESIGN_SECONDS = 300;
const MAX_UPLOAD_RETRIES = 2;

function sha256Hex(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

function hmacSha256(key: Buffer | string, data: string): Buffer {
  return createHmac('sha256', key).update(data, 'utf8').digest();
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (ch) =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sanitizeDownloadFilename(raw?: string): string {
  if (!raw) return 'document';
  const cleaned = raw
    .replace(/\.{2,}/g, '_')
    .replace(/[^A-Za-z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+/, '')
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : 'document';
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

/**
 * Ensures storage keys stay strictly inside the owning organization prefix without path traversal.
 */
export function assertTenantStorageKey(organizationId: string, storageKey: string): void {
  const expectedPrefix = `org/${organizationId}/`;
  if (
    !storageKey.startsWith(expectedPrefix) ||
    storageKey.includes('..') ||
    storageKey.includes('\\') ||
    storageKey.includes('\0')
  ) {
    throw new BadRequestException('Invalid tenant-scoped object storage key.');
  }
}

/**
 * Dependency-free S3/MinIO object storage client using AWS Signature Version 4.
 */
@Injectable()
export class ObjectStorageService {
  private readonly logger = new Logger(ObjectStorageService.name);

  getConfig(): ObjectStorageConfig {
    const endpoint = process.env.S3_ENDPOINT?.trim() || process.env.STORAGE_ENDPOINT?.trim() || null;
    const bucket = process.env.S3_BUCKET?.trim() || process.env.STORAGE_BUCKET?.trim() || null;
    const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim() || process.env.STORAGE_ACCESS_KEY?.trim() || null;
    const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim() || process.env.STORAGE_SECRET_KEY?.trim() || null;
    const region = process.env.S3_REGION?.trim() || process.env.STORAGE_REGION?.trim() || 'us-east-1';
    const forcePathStyle = process.env.S3_FORCE_PATH_STYLE !== 'false';
    const rawTimeout = Number(process.env.S3_TIMEOUT_MS ?? 5000);
    const timeoutMs = Number.isFinite(rawTimeout) ? Math.min(Math.max(rawTimeout, 500), 30_000) : 5000;
    return { endpoint, region, bucket, accessKeyId, secretAccessKey, forcePathStyle, timeoutMs };
  }

  isConfigured(): boolean {
    const cfg = this.getConfig();
    if (!cfg.endpoint || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) {
      return false;
    }
    try {
      const parsed = new URL(cfg.endpoint);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }

  private parseValidatedEndpoint(cfg: ObjectStorageConfig): URL {
    let base: URL;
    try {
      base = new URL(cfg.endpoint!);
    } catch {
      throw new ServiceUnavailableException('Object storage endpoint URL is invalid.');
    }
    if (base.protocol !== 'http:' && base.protocol !== 'https:') {
      throw new ServiceUnavailableException('Object storage endpoint must use http or https.');
    }
    base.username = '';
    base.password = '';
    return base;
  }

  private buildObjectUrl(cfg: ObjectStorageConfig, storageKey: string): { url: URL; canonicalUri: string } {
    const base = this.parseValidatedEndpoint(cfg);
    const encodedKey = storageKey.split('/').map(encodeRfc3986).join('/');
    if (cfg.forcePathStyle) {
      const prefix = base.pathname.replace(/\/+$/, '');
      const canonicalUri = `${prefix}/${encodeRfc3986(cfg.bucket!)}/${encodedKey}`;
      base.pathname = canonicalUri;
      return { url: base, canonicalUri };
    }
    base.hostname = `${cfg.bucket!}.${base.hostname}`;
    const canonicalUri = `/${encodedKey}`;
    base.pathname = canonicalUri;
    return { url: base, canonicalUri };
  }

  private buildSigningKey(secretKey: string, dateStamp: string, region: string): Buffer {
    const kDate = hmacSha256(`AWS4${secretKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, region);
    const kService = hmacSha256(kRegion, 's3');
    return hmacSha256(kService, 'aws4_request');
  }

  private signHeaders(
    cfg: ObjectStorageConfig,
    method: string,
    canonicalUri: string,
    host: string,
    payloadHash: string,
    contentType?: string,
    now = new Date(),
  ): Record<string, string> {
    const { amzDate, dateStamp } = formatAmzDate(now);
    const headers: Record<string, string> = {
      host,
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
    };
    if (contentType) {
      headers['content-type'] = contentType;
    }
    const sortedNames = Object.keys(headers).sort();
    const canonicalHeaders = sortedNames.map((k) => `${k}:${headers[k]!.trim()}\n`).join('');
    const signedHeaders = sortedNames.join(';');
    const canonicalRequest = [
      method.toUpperCase(),
      canonicalUri,
      '',
      canonicalHeaders,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');
    const signingKey = this.buildSigningKey(cfg.secretAccessKey!, dateStamp, cfg.region);
    const signature = hmacSha256(signingKey, stringToSign).toString('hex');

    return {
      'x-amz-content-sha256': payloadHash,
      'x-amz-date': amzDate,
      ...(contentType ? { 'content-type': contentType } : {}),
      Authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  async putObject(
    organizationId: string,
    storageKey: string,
    content: Buffer,
    contentType: string,
  ): Promise<PutObjectResult> {
    assertTenantStorageKey(organizationId, storageKey);
    const cfg = this.getConfig();
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException('Object storage (S3/MinIO) is not configured.');
    }

    const digest = sha256Hex(content);
    const { url, canonicalUri } = this.buildObjectUrl(cfg, storageKey);
    const headers = this.signHeaders(cfg, 'PUT', canonicalUri, url.host, digest, contentType);

    let lastError: unknown;
    for (let attempt = 0; attempt <= MAX_UPLOAD_RETRIES; attempt++) {
      try {
        const res = await fetch(url.toString(), {
          method: 'PUT',
          headers,
          body: new Uint8Array(content),
          signal: AbortSignal.timeout(cfg.timeoutMs),
        });
        if (!res.ok) {
          throw new Error(`S3 PUT failed with HTTP ${res.status}`);
        }
        return {
          bucket: cfg.bucket!,
          storageKey,
          sha256Hex: digest,
          sizeBytes: content.length,
        };
      } catch (err) {
        lastError = err;
        this.logger.warn(
          `Object storage PUT attempt ${attempt + 1} failed: ${sanitizeConnectionErrorMessage(err)}`,
        );
      }
    }

    throw new ServiceUnavailableException(
      `Object storage upload failed: ${sanitizeConnectionErrorMessage(lastError)}`,
    );
  }

  async headObject(organizationId: string, storageKey: string): Promise<HeadObjectResult> {
    assertTenantStorageKey(organizationId, storageKey);
    const cfg = this.getConfig();
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException('Object storage (S3/MinIO) is not configured.');
    }

    const { url, canonicalUri } = this.buildObjectUrl(cfg, storageKey);
    const headers = this.signHeaders(cfg, 'HEAD', canonicalUri, url.host, sha256Hex(''));

    try {
      const res = await fetch(url.toString(), {
        method: 'HEAD',
        headers,
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      if (res.status === 404) {
        return { exists: false };
      }
      if (!res.ok) {
        throw new ServiceUnavailableException(`Object storage HEAD failed with HTTP ${res.status}`);
      }
      const lenHeader = res.headers.get('content-length');
      const parsedLen = lenHeader !== null ? Number(lenHeader) : undefined;
      return {
        exists: true,
        ...(parsedLen !== undefined && Number.isFinite(parsedLen) ? { sizeBytes: parsedLen } : {}),
        ...(res.headers.get('content-type') ? { contentType: res.headers.get('content-type')! } : {}),
      };
    } catch (err) {
      if (err instanceof ServiceUnavailableException) throw err;
      throw new ServiceUnavailableException(
        `Object storage check failed: ${sanitizeConnectionErrorMessage(err)}`,
      );
    }
  }

  async getObject(organizationId: string, storageKey: string): Promise<Buffer> {
    assertTenantStorageKey(organizationId, storageKey);
    const cfg = this.getConfig();
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException('Object storage (S3/MinIO) is not configured.');
    }

    const { url, canonicalUri } = this.buildObjectUrl(cfg, storageKey);
    const headers = this.signHeaders(cfg, 'GET', canonicalUri, url.host, sha256Hex(''));

    try {
      const res = await fetch(url.toString(), {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      if (res.status === 404) {
        throw new NotFoundException('Stored document object was not found.');
      }
      if (!res.ok) {
        throw new ServiceUnavailableException(`Object storage GET failed with HTTP ${res.status}`);
      }
      return Buffer.from(await res.arrayBuffer());
    } catch (err) {
      if (err instanceof NotFoundException || err instanceof ServiceUnavailableException) throw err;
      throw new ServiceUnavailableException(
        `Object storage retrieval failed: ${sanitizeConnectionErrorMessage(err)}`,
      );
    }
  }

  async deleteObject(organizationId: string, storageKey: string): Promise<void> {
    assertTenantStorageKey(organizationId, storageKey);
    const cfg = this.getConfig();
    if (!this.isConfigured()) return;

    const { url, canonicalUri } = this.buildObjectUrl(cfg, storageKey);
    const headers = this.signHeaders(cfg, 'DELETE', canonicalUri, url.host, sha256Hex(''));

    try {
      const res = await fetch(url.toString(), {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      if (!res.ok && res.status !== 404) {
        throw new ServiceUnavailableException(`Object storage DELETE failed with HTTP ${res.status}`);
      }
    } catch (err) {
      if (err instanceof ServiceUnavailableException) throw err;
      throw new ServiceUnavailableException(
        `Object storage delete failed: ${sanitizeConnectionErrorMessage(err)}`,
      );
    }
  }

  createPresignedGetUrl(
    organizationId: string,
    storageKey: string,
    expiresInSeconds = DEFAULT_PRESIGN_SECONDS,
    now = new Date(),
    downloadFilename?: string,
  ): { url: string; expiresAt: string } {
    assertTenantStorageKey(organizationId, storageKey);
    const cfg = this.getConfig();
    if (!this.isConfigured()) {
      throw new ServiceUnavailableException('Object storage (S3/MinIO) is not configured.');
    }

    const ttl = Math.min(Math.max(Math.trunc(expiresInSeconds), MIN_PRESIGN_SECONDS), MAX_PRESIGN_SECONDS);
    const { url, canonicalUri } = this.buildObjectUrl(cfg, storageKey);
    const { amzDate, dateStamp } = formatAmzDate(now);
    const credentialScope = `${dateStamp}/${cfg.region}/s3/aws4_request`;

    const queryPairs: Array<[string, string]> = [
      ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
      ['X-Amz-Credential', `${cfg.accessKeyId}/${credentialScope}`],
      ['X-Amz-Date', amzDate],
      ['X-Amz-Expires', String(ttl)],
      ['X-Amz-SignedHeaders', 'host'],
    ];
    if (downloadFilename) {
      queryPairs.push([
        'response-content-disposition',
        `attachment; filename="${sanitizeDownloadFilename(downloadFilename)}"`,
      ]);
    }
    // AWS SigV4 requires strict ASCII code-point sort order (uppercase 'X' < lowercase 'r'), NOT localeCompare.
    queryPairs.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const canonicalQuery = queryPairs
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join('&');

    const canonicalRequest = [
      'GET',
      canonicalUri,
      canonicalQuery,
      `host:${url.host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      sha256Hex(canonicalRequest),
    ].join('\n');
    const signingKey = this.buildSigningKey(cfg.secretAccessKey!, dateStamp, cfg.region);
    const signature = hmacSha256(signingKey, stringToSign).toString('hex');

    url.search = `${canonicalQuery}&X-Amz-Signature=${signature}`;
    return {
      url: url.toString(),
      expiresAt: new Date(now.getTime() + ttl * 1000).toISOString(),
    };
  }

  async checkHealth(): Promise<StorageHealthReport> {
    const cfg = this.getConfig();
    if (!cfg.endpoint && !cfg.bucket && !cfg.accessKeyId && !cfg.secretAccessKey) {
      return {
        configured: false,
        healthy: false,
        status: 'not_configured',
        bucket: null,
      };
    }
    if (!this.isConfigured()) {
      return {
        configured: true,
        healthy: false,
        status: 'disconnected',
        bucket: cfg.bucket,
        error: 'Incomplete or invalid object storage configuration',
      };
    }

    try {
      const base = this.parseValidatedEndpoint(cfg);
      const canonicalUri = cfg.forcePathStyle
        ? `${base.pathname.replace(/\/+$/, '')}/${encodeRfc3986(cfg.bucket!)}`
        : '/';
      if (!cfg.forcePathStyle) {
        base.hostname = `${cfg.bucket!}.${base.hostname}`;
      }
      base.pathname = canonicalUri;
      const headers = this.signHeaders(cfg, 'HEAD', canonicalUri, base.host, sha256Hex(''));
      const res = await fetch(base.toString(), {
        method: 'HEAD',
        headers,
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
      if (res.ok) {
        return { configured: true, healthy: true, status: 'connected', bucket: cfg.bucket };
      }
      return {
        configured: true,
        healthy: false,
        status: 'disconnected',
        bucket: cfg.bucket,
        error: `HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        configured: true,
        healthy: false,
        status: 'disconnected',
        bucket: cfg.bucket,
        error: sanitizeConnectionErrorMessage(err),
      };
    }
  }
}
