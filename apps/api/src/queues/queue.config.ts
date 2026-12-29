import type { QueueDriver } from './queue.constants';

export interface QueueRuntimeConfig {
  driver: QueueDriver;
  redisUrl: string | null;
  concurrency: number;
  offlineSweeperCron: string;
  webhookReceiptReaperCron: string;
  documentExpirySweeperCron?: string;
  exportPurgeCron?: string;
  workersEnabled: boolean;
  queuePrefix?: string;
}

const VALID_REDIS_PROTOCOLS = new Set(['redis:', 'rediss:']);

/**
 * Redacts credentials from Redis/DB URIs prior to logging or health status formatting.
 */
export function redactConnectionUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.password) {
      parsed.password = '***';
    }
    if (parsed.username && !parsed.password) {
      parsed.username = '***';
    }
    return parsed.toString();
  } catch {
    return '[invalid-connection-url]';
  }
}

/**
 * Redacts embedded URI credentials or inline password/AUTH tokens from driver errors before logging.
 */
export function sanitizeConnectionErrorMessage(error: unknown): string {
  const raw =
    error instanceof Error
      ? error.message
      : typeof error === 'string'
        ? error
        : 'Unknown connection error';
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Unknown connection error';
  }
  return trimmed
    .replace(/\b(?:rediss?|postgres(?:ql)?|amqps?|https?):\/\/[^\s'"<>]+/gi, (match) =>
      redactConnectionUrl(match),
    )
    .replace(/\b(AUTH\s+)(\S+)/gi, '$1***')
    .replace(/\b(password[=:]\s*)(\S+)/gi, '$1***');
}

export function assertValidRedisUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Configuration error: REDIS_URL must be a valid redis:// or rediss:// URI.');
  }

  if (!VALID_REDIS_PROTOCOLS.has(parsed.protocol) || !parsed.hostname) {
    throw new Error('Configuration error: REDIS_URL must use redis:// or rediss:// with a valid host.');
  }

  return parsed.toString();
}

export function resolveQueueRuntimeConfig(): QueueRuntimeConfig {
  const nodeEnv = (process.env.NODE_ENV ?? 'development').toLowerCase();
  const isStrictEnv = nodeEnv === 'production' || nodeEnv === 'staging';

  const rawDriver = (process.env.QUEUE_DRIVER ?? 'inline').trim().toLowerCase();
  if (rawDriver !== 'inline' && rawDriver !== 'bullmq') {
    throw new Error('Configuration error: QUEUE_DRIVER must be either "inline" or "bullmq".');
  }
  const driver: QueueDriver = rawDriver;

  const rawRedisUrl = process.env.REDIS_URL?.trim();
  const redisUrl = rawRedisUrl && rawRedisUrl.length > 0 ? assertValidRedisUrl(rawRedisUrl) : null;

  if (driver === 'bullmq' && !redisUrl) {
    throw new Error(
      'Configuration error: REDIS_URL must be set when QUEUE_DRIVER=bullmq.',
    );
  }

  if (isStrictEnv && driver === 'bullmq' && redisUrl?.includes('CHANGE_ME')) {
    throw new Error(
      'Security configuration error: REDIS_URL cannot contain placeholder credentials in staging/production.',
    );
  }

  const parsedConcurrency = Number(process.env.BULLMQ_CONCURRENCY ?? 4);
  const concurrency = Number.isFinite(parsedConcurrency)
    ? Math.min(Math.max(Math.trunc(parsedConcurrency), 1), 32)
    : 4;

  const offlineSweeperCron =
    process.env.OFFLINE_SWEEPER_CRON?.trim() || '*/2 * * * *';
  const webhookReceiptReaperCron =
    process.env.WEBHOOK_RECEIPT_REAPER_CRON?.trim() || '*/15 * * * *';
  const documentExpirySweeperCron =
    process.env.DOCUMENT_EXPIRY_SWEEPER_CRON?.trim() || '0 */6 * * *';
  const exportPurgeCron =
    process.env.REPORT_EXPORT_PURGE_CRON?.trim() || '0 3 * * *';

  const workersDisabledInTest =
    nodeEnv === 'test' && process.env.ENABLE_QUEUE_WORKERS !== 'true';
  const workersEnabled =
    driver === 'bullmq' &&
    Boolean(redisUrl) &&
    !workersDisabledInTest &&
    process.env.ENABLE_QUEUE_WORKERS !== 'false';

  const rawPrefix = process.env.BULLMQ_PREFIX?.trim();
  const queuePrefix = rawPrefix && rawPrefix.length > 0 ? rawPrefix : undefined;

  return {
    driver,
    redisUrl,
    concurrency,
    offlineSweeperCron,
    webhookReceiptReaperCron,
    documentExpirySweeperCron,
    exportPurgeCron,
    workersEnabled,
    ...(queuePrefix ? { queuePrefix } : {}),
  };
}

interface BullMqConnectionLike {
  initializing?: Promise<unknown>;
  _client?: {
    on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  };
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  removeAllListeners?: (...args: unknown[]) => unknown;
}

export interface BullMqClosableResource {
  close?: (force?: boolean) => Promise<void>;
  connection?: BullMqConnectionLike;
  blockingConnection?: BullMqConnectionLike;
}

/**
 * Safely closes a BullMQ Queue or Worker even while its underlying ioredis connection is still
 * initializing or retrying against an unreachable broker. BullMQ's RedisConnection.close() invokes
 * `removeAllListeners()` and `_client.off('error', ...)` before an in-flight `initializing`
 * rejection or socket error finishes settling, which would otherwise emit `Unhandled 'error'`
 * and trigger an unhandled rejection in Node.
 */
export async function closeBullMqResourceSafely(
  resource: BullMqClosableResource | null | undefined,
): Promise<void> {
  if (!resource || typeof resource.close !== 'function') {
    return;
  }

  const noop = (): void => undefined;
  const conns = [resource.connection, resource.blockingConnection].filter(
    (conn): conn is BullMqConnectionLike => Boolean(conn),
  );

  for (const conn of conns) {
    conn.on?.('error', noop);
    conn._client?.on?.('error', noop);
    if (typeof conn.removeAllListeners === 'function') {
      const origRemoveAllListeners = conn.removeAllListeners.bind(conn);
      conn.removeAllListeners = (...args: unknown[]) => {
        const result = origRemoveAllListeners(...args);
        conn.on?.('error', noop);
        conn._client?.on?.('error', noop);
        return result;
      };
    }
    if (conn.initializing) {
      Promise.resolve(conn.initializing).catch(noop);
    }
  }

  try {
    await resource.close();
  } finally {
    for (const conn of conns) {
      if (conn.initializing) {
        await Promise.race([
          Promise.resolve(conn.initializing).catch(noop),
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 25);
            timer.unref?.();
          }),
        ]);
      }
    }
  }
}
