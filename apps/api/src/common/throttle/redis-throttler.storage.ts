import { Logger, ServiceUnavailableException } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface';
import type { MetricsService } from '../../observability/metrics.service';
import type { RedisService } from '../../queues/redis.service';

interface LocalCounter {
  hits: number;
  expiresAtMs: number;
  blockedUntilMs: number;
}

export type ThrottleOutagePolicy = 'closed' | 'local_fallback';

export interface RedisThrottlerStorageOptions {
  keyPrefix?: string;
  maxFallbackEntries?: number;
  authOutagePolicy?: ThrottleOutagePolicy;
  metricsService?: MetricsService;
}

/**
 * Atomic Redis Lua rate-limit script:
 * - Prevents non-atomic INCR + PEXPIRE gaps that would otherwise leak immortal keys on crash/disconnect.
 * - Enforces blockDuration atomically across all connected API instances.
 * Returns: { totalHits, pttlMs, isBlocked (0|1), timeToBlockExpireMs }.
 */
export const ATOMIC_THROTTLE_LUA = `
local key = KEYS[1]
local blockKey = KEYS[2]
local ttl = tonumber(ARGV[1])
local limit = tonumber(ARGV[2])
local blockDuration = tonumber(ARGV[3])

local bttl = redis.call('PTTL', blockKey)
if bttl > 0 then
  return { limit + 1, bttl, 1, bttl }
end

local hits = redis.call('INCR', key)
local pttl = redis.call('PTTL', key)
if hits == 1 or pttl < 0 then
  redis.call('PEXPIRE', key, ttl)
  pttl = ttl
end

if hits > limit then
  if blockDuration > 0 then
    redis.call('PSETEX', blockKey, blockDuration, '1')
    return { hits, pttl, 1, blockDuration }
  end
  return { hits, pttl, 1, 0 }
end

return { hits, pttl, 0, 0 }
`;

export function resolveAuthOutagePolicy(): ThrottleOutagePolicy {
  const configured = process.env.THROTTLE_AUTH_FAIL_POLICY?.trim().toLowerCase();
  if (configured === 'closed') return 'closed';
  if (configured === 'local_fallback') return 'local_fallback';
  return process.env.NODE_ENV === 'production' ? 'closed' : 'local_fallback';
}

/**
 * Distributed Redis-backed ThrottlerStorage using atomic Lua evaluation.
 * - General traffic degrades safely to a bounded, TTL-pruned local fallback during transient Redis outages.
 * - Sensitive `auth` routes fail closed (HTTP 503, zero Redis details leaked) when Redis IS configured
 *   and unreachable under the `closed` outage policy (default in production).
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly logger = new Logger(RedisThrottlerStorage.name);
  private readonly fallback = new Map<string, LocalCounter>();
  private readonly keyPrefix: string;
  private readonly maxFallbackEntries: number;
  private readonly authOutagePolicy: ThrottleOutagePolicy;
  private readonly metricsService?: MetricsService;

  constructor(
    private readonly redisService?: RedisService,
    options: RedisThrottlerStorageOptions = {},
  ) {
    this.keyPrefix = options.keyPrefix ?? 'fleetos:throttle';
    this.maxFallbackEntries = options.maxFallbackEntries ?? 5_000;
    this.authOutagePolicy = options.authOutagePolicy ?? resolveAuthOutagePolicy();
    this.metricsService = options.metricsService;
  }

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const safeTtlMs = Math.max(100, Math.trunc(ttl));
    const safeLimit = Math.max(1, Math.trunc(limit));
    const safeBlockMs = Math.max(0, Math.trunc(blockDuration));
    const namespacedKey = `${this.keyPrefix}:${throttlerName}:${key}`;
    const blockKey = `${namespacedKey}:blocked`;

    const redisConfigured = Boolean(this.redisService?.isConfigured?.() ?? false);
    const redis = this.redisService?.getOrCreateSharedClient?.();
    if (redis) {
      try {
        if (redis.status === 'wait' && typeof redis.connect === 'function') {
          await redis.connect();
        }
        const raw = (await redis.eval(
          ATOMIC_THROTTLE_LUA,
          2,
          namespacedKey,
          blockKey,
          String(safeTtlMs),
          String(safeLimit),
          String(safeBlockMs),
        )) as Array<number | string>;
        const hits = Number(raw?.[0] ?? 1);
        const pttlMs = Math.max(Number(raw?.[1] ?? safeTtlMs), 0);
        const isBlocked = Number(raw?.[2] ?? 0) === 1;
        const blockTtlMs = Math.max(Number(raw?.[3] ?? 0), 0);
        this.metricsService?.recordThrottleDecision(throttlerName, isBlocked ? 'blocked' : 'allowed');

        return {
          totalHits: hits,
          timeToExpire: Math.ceil(pttlMs / 1000),
          isBlocked,
          timeToBlockExpire: Math.ceil(blockTtlMs / 1000),
        };
      } catch {
        this.logger.warn(`Redis throttle evaluation unavailable for policy=${throttlerName}; applying outage policy.`);
        if (throttlerName === 'auth' && redisConfigured && this.authOutagePolicy === 'closed') {
          this.metricsService?.recordThrottleDecision(throttlerName, 'fail_closed');
          throw new ServiceUnavailableException(
            'Authentication rate limiting is temporarily unavailable. Please retry shortly.',
          );
        }
      }
    } else if (throttlerName === 'auth' && redisConfigured && this.authOutagePolicy === 'closed') {
      this.metricsService?.recordThrottleDecision(throttlerName, 'fail_closed');
      throw new ServiceUnavailableException(
        'Authentication rate limiting is temporarily unavailable. Please retry shortly.',
      );
    }

    this.metricsService?.recordThrottleDecision(throttlerName, 'fallback');
    return this.incrementFallback(namespacedKey, safeTtlMs, safeLimit, safeBlockMs, throttlerName);
  }

  private incrementFallback(
    key: string,
    ttlMs: number,
    limit: number,
    blockDurationMs: number,
    throttlerName: string,
  ): ThrottlerStorageRecord {
    const now = Date.now();
    let entry = this.fallback.get(key);
    if (!entry || entry.expiresAtMs <= now) {
      if (this.fallback.size >= this.maxFallbackEntries) {
        // Purge expired entries before evicting oldest active key
        for (const [k, v] of this.fallback.entries()) {
          if (v.expiresAtMs <= now && v.blockedUntilMs <= now) {
            this.fallback.delete(k);
          }
        }
      }
      if (this.fallback.size >= this.maxFallbackEntries) {
        const oldest = this.fallback.keys().next().value;
        if (oldest !== undefined) this.fallback.delete(oldest);
      }
      entry = { hits: 0, expiresAtMs: now + ttlMs, blockedUntilMs: 0 };
      this.fallback.set(key, entry);
    }

    entry.hits += 1;
    const isBlocked = entry.hits > limit || entry.blockedUntilMs > now;
    if (entry.hits > limit && blockDurationMs > 0 && entry.blockedUntilMs <= now) {
      entry.blockedUntilMs = now + blockDurationMs;
    }
    if (isBlocked) {
      this.metricsService?.recordThrottleDecision(throttlerName, 'blocked');
    }

    return {
      totalHits: entry.hits,
      timeToExpire: Math.max(0, Math.ceil((entry.expiresAtMs - now) / 1000)),
      isBlocked,
      timeToBlockExpire:
        entry.blockedUntilMs > now ? Math.ceil((entry.blockedUntilMs - now) / 1000) : 0,
    };
  }
}
