import { BadRequestException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { sanitizeConnectionErrorMessage } from '../../queues/queue.config';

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
  sleepFn?: (ms: number) => Promise<void>;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_BACKOFF_MS = 250;
const MAX_RETRY_AFTER_MS = 30_000;

const PRIVATE_IPV4_REGEX =
  /^(?:127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
const NON_DOTTED_IPV4_REGEX = /^(?:0x[0-9a-f]+|\d+)$/i;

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

/**
 * Executes bounded, SSRF-checked HTTPS requests to OEM telematics APIs with 429 Retry-After
 * handling, transient 5xx/network exponential backoff, timeouts, and secret-free errors.
 */
export async function executeOemJsonRequest<T = unknown>(
  providerLabel: string,
  options: OemHttpRequestOptions,
): Promise<T> {
  const fetchImpl = options.fetchFn ?? globalThis.fetch;
  const sleepImpl = options.sleepFn ?? defaultSleep;
  const timeoutMs = Math.min(Math.max(Math.trunc(options.timeoutMs ?? DEFAULT_TIMEOUT_MS), 250), 30_000);
  const maxRetries = Math.min(Math.max(Math.trunc(options.maxRetries ?? DEFAULT_MAX_RETRIES), 0), 5);
  const baseBackoffMs = Math.max(options.baseBackoffMs ?? DEFAULT_BASE_BACKOFF_MS, 10);

  let lastError: Error | null = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetchImpl(options.url, {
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

      if (response.ok) {
        return (await response.json()) as T;
      }

      const status = response.status;
      if (status === 401 || status === 403) {
        throw new UnauthorizedException(
          `${providerLabel} authentication rejected (HTTP ${status}). Verify credentials and API scopes.`,
        );
      }

      if (status === 429 || status === 502 || status === 503 || status === 504) {
        if (attempt < maxRetries) {
          const retryAfter = status === 429 ? parseRetryAfterMs(response.headers.get('retry-after')) : null;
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
