import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { BadRequestException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { sanitizeConnectionErrorMessage } from '../../queues/queue.config';

export interface ResolvedDnsAddress {
  address: string;
  family: 4 | 6;
}

export type OemDnsLookupFn = (hostname: string) => Promise<ResolvedDnsAddress[]>;

export interface OemHttpRequestOptions {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  allowInsecureLoopback?: boolean;
  fetchFn?: typeof fetch;
  lookupFn?: OemDnsLookupFn;
  sleepFn?: (ms: number) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_BACKOFF_MS = 250;
const MAX_RETRY_AFTER_MS = 30_000;
const MAX_OEM_RESPONSE_BYTES = 10 * 1024 * 1024;

const PRIVATE_IPV4_REGEX =
  /^(?:127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
const NON_DOTTED_IPV4_REGEX = /^(?:0x[0-9a-f]+|\d+)$/i;

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function isPrivateOrReservedIpv4(ip: string): boolean {
  const num = ipv4ToInt(ip);
  if (num === null) return true;
  const a = (num >>> 24) & 0xff;
  const b = (num >>> 16) & 0xff;
  const c = (num >>> 8) & 0xff;

  if (a === 0 || a === 10 || a === 127) return true; // "this network", RFC1918, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // RFC1918
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol / TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return true; // 6to4 relay
  if (a === 192 && b === 168) return true; // RFC1918
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function expandIpv6Hextets(rawIp: string): number[] | null {
  const clean = rawIp.split('%')[0]!.toLowerCase();
  const lastColon = clean.lastIndexOf(':');
  let normalized = clean;
  if (clean.includes('.') && lastColon !== -1) {
    const v4Part = clean.slice(lastColon + 1);
    const v4Int = ipv4ToInt(v4Part);
    if (v4Int === null) return null;
    const hi = ((v4Int >>> 16) & 0xffff).toString(16);
    const lo = (v4Int & 0xffff).toString(16);
    normalized = `${clean.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const sides = normalized.split('::');
  if (sides.length > 2) return null;
  const left = sides[0] ? sides[0].split(':') : [];
  const right = sides.length === 2 && sides[1] ? sides[1].split(':') : [];
  const missing = 8 - (left.length + right.length);
  if ((sides.length === 1 && left.length !== 8) || (sides.length === 2 && missing < 0)) {
    return null;
  }

  const full = sides.length === 2 ? [...left, ...Array<string>(missing).fill('0'), ...right] : left;
  if (full.length !== 8) return null;

  const hextets: number[] = [];
  for (const group of full) {
    if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
    hextets.push(Number.parseInt(group, 16));
  }
  return hextets;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const h = expandIpv6Hextets(ip);
  if (!h) return true;

  const isAllZeroPrefix6 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
  // Unspecified :: and loopback ::1
  if (isAllZeroPrefix6 && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
    return true;
  }
  // IPv4-mapped ::ffff:0:0/96 and legacy IPv4-compatible ::/96
  if (isAllZeroPrefix6 && (h[5] === 0xffff || h[5] === 0)) {
    const embedded = `${h[6]! >>> 8}.${h[6]! & 0xff}.${h[7]! >>> 8}.${h[7]! & 0xff}`;
    return isPrivateOrReservedIpv4(embedded);
  }
  // NAT64 64:ff9b::/96 & 64:ff9b:1::/48 -> block
  if (h[0] === 0x0064 && h[1] === 0xff9b) {
    return true;
  }
  // Discard prefix 100::/64
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
    return true;
  }
  // Teredo / benchmarking / documentation under 2001::/16
  if (
    h[0] === 0x2001 &&
    (h[1] === 0x0000 || h[1] === 0x0002 || h[1] === 0x0db8 || h[1] === 0x0010)
  ) {
    return true;
  }
  // 6to4 2002::/16 embeds an IPv4 address in h[1] and h[2]
  if (h[0] === 0x2002) {
    const embedded = `${h[1]! >>> 8}.${h[1]! & 0xff}.${h[2]! >>> 8}.${h[2]! & 0xff}`;
    return isPrivateOrReservedIpv4(embedded);
  }
  // Unique Local Addresses fc00::/7
  if ((h[0]! & 0xfe00) === 0xfc00) return true;
  // Link-local fe80::/10 & deprecated site-local fec0::/10
  if ((h[0]! & 0xffc0) === 0xfe80 || (h[0]! & 0xffc0) === 0xfec0) return true;
  // Multicast ff00::/8
  if ((h[0]! & 0xff00) === 0xff00) return true;

  return false;
}

export function isPublicIpAddress(ip: string): boolean {
  const clean = ip.replace(/^\[|\]$/g, '');
  const version = net.isIP(clean);
  if (version === 4) {
    return !isPrivateOrReservedIpv4(clean);
  }
  if (version === 6) {
    return !isPrivateOrReservedIpv6(clean);
  }
  return false;
}

async function defaultDnsLookup(hostname: string): Promise<ResolvedDnsAddress[]> {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return records
    .filter((r): r is { address: string; family: 4 | 6 } => r.family === 4 || r.family === 6)
    .map((r) => ({ address: r.address, family: r.family }));
}

/**
 * Resolves the hostname once via DNS and rejects any loopback, private, CGNAT,
 * link-local, metadata, or tunneling IP address before TCP/TLS connection establishment.
 */
export async function resolveAndAssertPublicHost(
  hostname: string,
  lookupFn: OemDnsLookupFn = defaultDnsLookup,
): Promise<ResolvedDnsAddress[]> {
  const cleanHost = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(cleanHost) !== 0) {
    if (!isPublicIpAddress(cleanHost)) {
      throw new BadRequestException('OEM API hostname cannot target private or non-routable IP addresses.');
    }
    return [{ address: cleanHost, family: net.isIP(cleanHost) as 4 | 6 }];
  }

  let resolved: ResolvedDnsAddress[];
  try {
    resolved = await lookupFn(cleanHost);
  } catch (err) {
    throw new ServiceUnavailableException(
      `OEM DNS resolution failed: ${sanitizeConnectionErrorMessage(err)}`,
    );
  }

  if (resolved.length === 0) {
    throw new ServiceUnavailableException('OEM DNS resolution returned no addresses.');
  }

  for (const entry of resolved) {
    if (!isPublicIpAddress(entry.address)) {
      throw new BadRequestException(
        'OEM API hostname resolved to a private or non-routable IP address (SSRF blocked).',
      );
    }
  }

  return resolved;
}

/**
 * Validates outbound OEM API base URLs to prevent SSRF and cleartext credential exposure.
 * Only allows HTTPS public hosts unless `allowInsecureLoopback` is explicitly set for local tests.
 */
export function assertAllowedOemBaseUrl(
  rawUrl: string,
  options?: { allowInsecureLoopback?: boolean; allowedHostSuffixes?: readonly string[] },
): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new BadRequestException('OEM API base URL must be a valid URL.');
  }

  const hostname = parsed.hostname.toLowerCase();
  const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';

  if (parsed.protocol !== 'https:') {
    if (!(options?.allowInsecureLoopback && isLoopback && parsed.protocol === 'http:')) {
      throw new BadRequestException('OEM API base URL must use https://.');
    }
  }

  if (parsed.username || parsed.password) {
    throw new BadRequestException('OEM API base URL must not embed credentials.');
  }

  if (!options?.allowInsecureLoopback) {
    if (
      isLoopback ||
      PRIVATE_IPV4_REGEX.test(hostname) ||
      NON_DOTTED_IPV4_REGEX.test(hostname) ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal')
    ) {
      throw new BadRequestException('OEM API base URL cannot target loopback or private network hosts.');
    }
    if (
      hostname.includes(':') &&
      (hostname === '::1' ||
        hostname.startsWith('[fc') ||
        hostname.startsWith('[fd') ||
        hostname.startsWith('[fe80') ||
        hostname.startsWith('[::ffff:'))
    ) {
      throw new BadRequestException('OEM API base URL cannot target private IPv6 hosts.');
    }
  }

  if (options?.allowedHostSuffixes && options.allowedHostSuffixes.length > 0 && !isLoopback) {
    const matched = options.allowedHostSuffixes.some(
      (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`),
    );
    if (!matched) {
      throw new BadRequestException(
        `OEM API host "${hostname}" is not in the allowed vendor domains (${options.allowedHostSuffixes.join(', ')}).`,
      );
    }
  }

  return parsed.origin + parsed.pathname.replace(/\/+$/, '');
}

function parseRetryAfterMs(headerValue: string | null): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    return Math.min(Math.max(Number(trimmed) * 1000, 50), MAX_RETRY_AFTER_MS);
  }
  const dateMs = Date.parse(trimmed);
  if (!Number.isNaN(dateMs)) {
    return Math.min(Math.max(dateMs - Date.now(), 50), MAX_RETRY_AFTER_MS);
  }
  return null;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function redactTokenError(providerLabel: string, error: unknown): string {
  return sanitizeConnectionErrorMessage(error)
    .replace(/\b(Bearer\s+)(\S+)/gi, '$1***')
    .replace(/\b(sessionId["']?\s*[:=]\s*["']?)([^"',\s}]+)/gi, '$1***')
    .replace(/\b(apiToken["']?\s*[:=]\s*["']?)([^"',\s}]+)/gi, '$1***')
    .replace(/\b(webhookSecret["']?\s*[:=]\s*["']?)([^"',\s}]+)/gi, '$1***')
    .trim() || `${providerLabel} API request failed`;
}

interface RawHttpResponse {
  ok: boolean;
  status: number;
  retryAfterHeader: string | null;
  parseJson: () => Promise<unknown>;
}

async function executePinnedNodeHttpRequest(
  providerLabel: string,
  parsedUrl: URL,
  options: OemHttpRequestOptions,
  timeoutMs: number,
  pinned: ResolvedDnsAddress | null,
): Promise<RawHttpResponse> {
  const isHttps = parsedUrl.protocol === 'https:';
  const transport = isHttps ? https : http;
  const bodyString = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    ...(bodyString !== undefined
      ? {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(bodyString)),
        }
      : {}),
    ...options.headers,
  };

  return new Promise<RawHttpResponse>((resolve, reject) => {
    const reqOptions: https.RequestOptions = {
      protocol: parsedUrl.protocol,
      hostname: parsedUrl.hostname,
      port: parsedUrl.port ? Number(parsedUrl.port) : isHttps ? 443 : 80,
      path: `${parsedUrl.pathname}${parsedUrl.search}`,
      method: options.method,
      headers,
      timeout: timeoutMs,
      ...(isHttps
        ? {
            rejectUnauthorized: true,
            ...(net.isIP(parsedUrl.hostname) === 0 ? { servername: parsedUrl.hostname } : {}),
          }
        : {}),
      ...(pinned
        ? {
            lookup: ((
              _hostname: string,
              opts: { all?: boolean } | number,
              cb: (
                err: NodeJS.ErrnoException | null,
                address: string | Array<{ address: string; family: number }>,
                family?: number,
              ) => void,
            ) => {
              if (typeof opts === 'object' && opts?.all) {
                cb(null, [{ address: pinned.address, family: pinned.family }]);
                return;
              }
              cb(null, pinned.address, pinned.family);
            }) as https.RequestOptions['lookup'],
          }
        : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        res.resume();
        reject(new BadRequestException(`${providerLabel} API attempted an unpermitted HTTP ${status} redirect.`));
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let abortedForSize = false;

      res.on('data', (chunk: Buffer) => {
        totalBytes += chunk.length;
        if (totalBytes > MAX_OEM_RESPONSE_BYTES) {
          abortedForSize = true;
          res.destroy();
          reject(new BadRequestException(`${providerLabel} API response exceeded maximum allowed size.`));
          return;
        }
        chunks.push(chunk);
      });

      res.on('end', () => {
        if (abortedForSize) return;
        const retryHeaderRaw = res.headers['retry-after'];
        const retryAfterHeader = Array.isArray(retryHeaderRaw)
          ? (retryHeaderRaw[0] ?? null)
          : (retryHeaderRaw ?? null);
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          ok: status >= 200 && status < 300,
          status,
          retryAfterHeader,
          parseJson: async () => JSON.parse(text),
        });
      });

      res.on('error', (err) => {
        if (!abortedForSize) reject(err);
      });
    });

    req.on('timeout', () => {
      req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
    });
    req.on('error', reject);

    if (bodyString !== undefined) {
      req.write(bodyString);
    }
    req.end();
  });
}

/**
 * Executes bounded, SSRF-checked & DNS-pinned HTTPS requests to OEM telematics APIs with
 * 429 Retry-After handling, transient 5xx/network exponential backoff, zero redirects,
 * timeouts, and secret-free errors.
 */
export async function executeOemJsonRequest<T = unknown>(
  providerLabel: string,
  options: OemHttpRequestOptions,
): Promise<T> {
  assertAllowedOemBaseUrl(options.url, { allowInsecureLoopback: options.allowInsecureLoopback });
  const parsedUrl = new URL(options.url.trim());
  const sleepImpl = options.sleepFn ?? defaultSleep;
  const timeoutMs = Math.min(Math.max(Math.trunc(options.timeoutMs ?? DEFAULT_TIMEOUT_MS), 250), 30_000);
  const maxRetries = Math.min(Math.max(Math.trunc(options.maxRetries ?? DEFAULT_MAX_RETRIES), 0), 5);
  const baseBackoffMs = Math.max(options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS, 10);

  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      let response: RawHttpResponse;
      if (options.fetchFn) {
        if (!options.allowInsecureLoopback && options.lookupFn) {
          await resolveAndAssertPublicHost(parsedUrl.hostname, options.lookupFn);
        }
        const fetchRes = await options.fetchFn(options.url, {
          method: options.method,
          redirect: 'error',
          headers: {
            Accept: 'application/json',
            ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...options.headers,
          },
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
          signal: AbortSignal.timeout(timeoutMs),
        });
        response = {
          ok: fetchRes.ok,
          status: fetchRes.status,
          retryAfterHeader: fetchRes.headers.get('retry-after'),
          parseJson: () => fetchRes.json(),
        };
      } else {
        const pinned = options.allowInsecureLoopback
          ? null
          : ((await resolveAndAssertPublicHost(parsedUrl.hostname, options.lookupFn))[0] ?? null);
        response = await executePinnedNodeHttpRequest(
          providerLabel,
          parsedUrl,
          options,
          timeoutMs,
          pinned,
        );
      }

      if (response.ok) {
        return (await response.parseJson()) as T;
      }

      const status = response.status;
      if (status === 401 || status === 403) {
        throw new UnauthorizedException(
          `${providerLabel} authentication rejected (HTTP ${status}). Verify credentials and API scopes.`,
        );
      }

      if (status === 429 || status === 502 || status === 503 || status === 504) {
        if (attempt < maxRetries) {
          const retryAfter = status === 429 ? parseRetryAfterMs(response.retryAfterHeader) : null;
          const backoff = retryAfter ?? Math.min(baseBackoffMs * 2 ** attempt, MAX_RETRY_AFTER_MS);
          await sleepImpl(backoff);
          continue;
        }
        throw new ServiceUnavailableException(
          `${providerLabel} API temporarily unavailable after ${attempt + 1} attempts (HTTP ${status}).`,
        );
      }

      throw new BadRequestException(`${providerLabel} API returned HTTP ${status}.`);
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof BadRequestException) {
        throw error;
      }
      if (error instanceof ServiceUnavailableException && attempt >= maxRetries) {
        throw error;
      }
      const safeMsg = redactTokenError(providerLabel, error);
      lastError = new ServiceUnavailableException(`${providerLabel} request error: ${safeMsg}`);
      if (attempt < maxRetries) {
        await sleepImpl(Math.min(baseBackoffMs * 2 ** attempt, MAX_RETRY_AFTER_MS));
        continue;
      }
    }
  }

  throw lastError ?? new ServiceUnavailableException(`${providerLabel} API request failed.`);
}
