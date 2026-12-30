import { Inject, Injectable, Logger, OnModuleDestroy, Optional } from '@nestjs/common';
import Redis, { type RedisOptions } from 'ioredis';
import {
  redactConnectionUrl,
  resolveQueueRuntimeConfig,
  sanitizeConnectionErrorMessage,
  type QueueRuntimeConfig,
} from './queue.config';
import type { QueueDriver } from './queue.constants';

export interface RedisHealthReport {
  configured: boolean;
  driver: QueueDriver;
  healthy: boolean;
  target?: string;
  latencyMs?: number;
  error?: string;
}

export const REDIS_CONFIG_OVERRIDE = Symbol('REDIS_CONFIG_OVERRIDE');

@Injectable()
export class RedisService implements OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private readonly config: QueueRuntimeConfig;
  private readonly managedClients = new Set<Redis>();
  private sharedClient: Redis | null = null;
  private destroying = false;
  private destroyPromise: Promise<void> | null = null;

  constructor(@Optional() @Inject(REDIS_CONFIG_OVERRIDE) configOverride?: QueueRuntimeConfig) {
    this.config = configOverride ?? resolveQueueRuntimeConfig();
  }

  getConfig(): QueueRuntimeConfig {
    return this.config;
  }

  isConfigured(): boolean {
    return this.config.redisUrl !== null;
  }

  buildRedisOptions(role: string, lazyConnect = true): RedisOptions | null {
    if (!this.config.redisUrl) return null;
    const parsed = new URL(this.config.redisUrl);
    const dbSegment = parsed.pathname.replace(/^\//, '').trim();
    const parsedDb = dbSegment.length > 0 ? Number(dbSegment) : 0;

    return {
      host: parsed.hostname,
      port: parsed.port ? Number(parsed.port) : 6379,
      ...(parsed.username ? { username: decodeURIComponent(parsed.username) } : {}),
      ...(parsed.password ? { password: decodeURIComponent(parsed.password) } : {}),
      db: Number.isFinite(parsedDb) && parsedDb >= 0 ? Math.trunc(parsedDb) : 0,
      ...(parsed.protocol === 'rediss:' ? { tls: {} } : {}),
      connectionName: `fleetos-${role}`,
      maxRetriesPerRequest: null,
      connectTimeout: 3_000,
      enableReadyCheck: true,
      lazyConnect,
    };
  }

  createClient(role: string, optionsOverride?: Partial<RedisOptions>): Redis | null {
    const baseOptions = this.buildRedisOptions(role);
    if (!baseOptions) return null;

    const client = new Redis({ ...baseOptions, ...optionsOverride });
    client.on('error', (error) => {
      if (this.destroying) return;
      const target = this.config.redisUrl ? redactConnectionUrl(this.config.redisUrl) : 'redis';
      this.logger.warn(
        `Redis client (${role} @ ${target}) error: ${sanitizeConnectionErrorMessage(error)}`,
      );
    });
    this.managedClients.add(client);
    return client;
  }

  getOrCreateSharedClient(): Redis | null {
    // Recreate automatically after a terminal disconnect so Redis restarts recover without restarting the API process.
    if (this.sharedClient && this.sharedClient.status === 'end') {
      this.managedClients.delete(this.sharedClient);
      this.sharedClient = null;
    }
    if (!this.sharedClient) {
      this.sharedClient = this.createClient('shared', {
        commandTimeout: 2_500,
        retryStrategy: (times) => (times <= 2 ? 150 : null),
      });
    }
    return this.sharedClient;
  }

  async ping(): Promise<RedisHealthReport> {
    if (!this.config.redisUrl) {
      return {
        configured: false,
        driver: this.config.driver,
        healthy: false,
      };
    }

    const target = redactConnectionUrl(this.config.redisUrl);
    const client = this.getOrCreateSharedClient();
    if (!client) {
      return {
        configured: true,
        driver: this.config.driver,
        healthy: false,
        target,
      };
    }

    const started = Date.now();
    let timeoutHandle: NodeJS.Timeout | undefined;
    try {
      const pingPromise = (async () => {
        if (client.status === 'wait') {
          await client.connect();
        }
        return client.ping();
      })();
      pingPromise.catch(() => undefined);
      const response = await Promise.race([
        pingPromise,
        new Promise<never>((_, reject) => {
          timeoutHandle = setTimeout(() => reject(new Error('Redis ping timed out')), 2_500);
          timeoutHandle.unref?.();
        }),
      ]);
      return {
        configured: true,
        driver: this.config.driver,
        healthy: response === 'PONG',
        target,
        latencyMs: Date.now() - started,
      };
    } catch (error) {
      return {
        configured: true,
        driver: this.config.driver,
        healthy: false,
        target,
        latencyMs: Date.now() - started,
        error: sanitizeConnectionErrorMessage(error),
      };
    } finally {
      if (timeoutHandle) {
        clearTimeout(timeoutHandle);
      }
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.destroyPromise) {
      return this.destroyPromise;
    }
    this.destroying = true;
    this.destroyPromise = (async () => {
      const clients = Array.from(this.managedClients);
      this.managedClients.clear();
      this.sharedClient = null;

      await Promise.allSettled(
        clients.map(async (client) => {
          try {
            if (client.status === 'end') return;
            if (client.status === 'wait') {
              client.disconnect(false);
              return;
            }
            const quitPromise = client.quit();
            quitPromise.catch(() => undefined);
            await Promise.race([
              quitPromise,
              new Promise((resolve) => setTimeout(resolve, 2_000)),
            ]);
          } catch {
            client.disconnect(false);
          }
        }),
      );
    })().finally(() => {
      this.destroyPromise = null;
    });
    return this.destroyPromise;
  }
}
