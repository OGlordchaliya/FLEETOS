import { INestApplicationContext, Logger } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type Redis from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';
import { sanitizeConnectionErrorMessage } from './queue.config';
import { RedisService } from './redis.service';

export type SocketAdapterMode = 'redis' | 'memory-fallback';

export interface RedisIoAdapterConnectOptions {
  maxAttempts?: number;
  retryDelayMs?: number;
  connectTimeoutMs?: number;
  scheduleBackgroundRecovery?: boolean;
  backgroundRetryDelayMs?: number;
}

export interface RedisIoAdapterStatus {
  configured: boolean;
  connected: boolean;
  mode: SocketAdapterMode;
  lastError: string | null;
}

type SocketServerWithNamespaces = Server & {
  adapter?: (fn: ReturnType<typeof createAdapter>) => void;
  _nsps?: Map<
    string,
    {
      sockets: Map<string, { id: string; rooms: Set<string> }>;
      adapter: { addAll: (id: string, rooms: Set<string>) => void };
    }
  >;
};

export class RedisIoAdapter extends IoAdapter {
  private readonly logger = new Logger(RedisIoAdapter.name);
  private adapterConstructor: ReturnType<typeof createAdapter> | null = null;
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;
  private mode: SocketAdapterMode = 'memory-fallback';
  private lastError: string | null = null;
  private closed = false;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private connectInFlight: Promise<boolean> | null = null;
  private closeInFlight: Promise<void> | null = null;
  private readonly createdServers = new Set<SocketServerWithNamespaces>();

  constructor(
    appOrHttpServer: INestApplicationContext,
    private readonly redisService: RedisService,
  ) {
    super(appOrHttpServer);
  }

  getStatus(): RedisIoAdapterStatus {
    return {
      configured: this.redisService.isConfigured(),
      connected: this.mode === 'redis' && this.adapterConstructor !== null,
      mode: this.mode,
      lastError: this.lastError,
    };
  }

  async connectToRedis(options: RedisIoAdapterConnectOptions = {}): Promise<boolean> {
    if (this.closed || !this.redisService.isConfigured()) {
      this.mode = 'memory-fallback';
      this.adapterConstructor = null;
      return false;
    }

    if (this.connectInFlight) {
      return this.connectInFlight;
    }

    const promise = this.establishRedisConnection(options).finally(() => {
      if (this.connectInFlight === promise) {
        this.connectInFlight = null;
      }
    });
    this.connectInFlight = promise;
    return promise;
  }

  private async establishRedisConnection(options: RedisIoAdapterConnectOptions): Promise<boolean> {
    const maxAttempts = Math.max(1, Math.trunc(options.maxAttempts ?? 2));
    const retryDelayMs = Math.max(0, Math.trunc(options.retryDelayMs ?? 200));
    const connectTimeoutMs = Math.max(100, Math.trunc(options.connectTimeoutMs ?? 2_000));
    const scheduleRecovery = options.scheduleBackgroundRecovery ?? true;
    const backgroundRetryDelayMs = Math.max(500, Math.trunc(options.backgroundRetryDelayMs ?? 15_000));

    let lastFailureMessage = 'Redis adapter unavailable';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      if (this.closed) return false;

      const pub = this.redisService.createClient('ws-pub', { connectTimeout: connectTimeoutMs });
      const sub = this.redisService.createClient('ws-sub', { connectTimeout: connectTimeoutMs });
      if (!pub || !sub) {
        this.mode = 'memory-fallback';
        this.adapterConstructor = null;
        return false;
      }

      let timeoutHandle: NodeJS.Timeout | undefined;
      try {
        const connectPromise = Promise.all([pub.connect(), sub.connect()]);
        connectPromise.catch(() => undefined);
        await Promise.race([
          connectPromise,
          new Promise<never>((_, reject) => {
            timeoutHandle = setTimeout(
              () => reject(new Error(`Redis WS connect timed out after ${connectTimeoutMs}ms`)),
              connectTimeoutMs,
            );
            timeoutHandle.unref?.();
          }),
        ]);

        if (this.closed) {
          pub.disconnect(false);
          sub.disconnect(false);
          return false;
        }

        const prevClients = [this.pubClient, this.subClient].filter((c): c is Redis => c !== null);
        this.clearReconnectTimer();
        this.pubClient = pub;
        this.subClient = sub;
        this.adapterConstructor = createAdapter(pub, sub);
        this.mode = 'redis';
        this.lastError = null;

        for (const server of this.createdServers) {
          this.applyRedisAdapterToServer(server, this.adapterConstructor);
        }

        await Promise.allSettled(
          prevClients.map((client) => (client.status === 'end' ? Promise.resolve() : client.quit())),
        );

        this.logger.log('Socket.IO Redis pub/sub adapter connected for /telemetry scaling.');
        return true;
      } catch (error) {
        lastFailureMessage = sanitizeConnectionErrorMessage(error);
        pub.disconnect(false);
        sub.disconnect(false);

        if (attempt < maxAttempts && !this.closed && retryDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        }
      } finally {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
      }
    }

    this.pubClient = null;
    this.subClient = null;
    this.adapterConstructor = null;
    this.mode = 'memory-fallback';
    this.lastError = lastFailureMessage;
    this.logger.warn(
      `Socket.IO Redis adapter unavailable (${lastFailureMessage}); falling back to single-node memory.`,
    );

    if (scheduleRecovery && !this.closed) {
      this.scheduleBackgroundRecovery(backgroundRetryDelayMs);
    }

    return false;
  }

  private scheduleBackgroundRecovery(delayMs: number): void {
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed || this.mode === 'redis') return;
      void this.connectToRedis({
        maxAttempts: 1,
        scheduleBackgroundRecovery: true,
        backgroundRetryDelayMs: delayMs,
      });
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private applyRedisAdapterToServer(
    server: SocketServerWithNamespaces,
    ctor: ReturnType<typeof createAdapter>,
  ): void {
    if (typeof server?.adapter !== 'function') {
      return;
    }
    server.adapter(ctor);
    if (server._nsps instanceof Map) {
      for (const nsp of server._nsps.values()) {
        for (const socket of nsp.sockets.values()) {
          nsp.adapter.addAll(socket.id, new Set(socket.rooms));
        }
      }
    }
  }

  override createIOServer(port: number, options?: ServerOptions): unknown {
    const server = super.createIOServer(port, options) as SocketServerWithNamespaces;
    this.createdServers.add(server);
    if (this.adapterConstructor) {
      this.applyRedisAdapterToServer(server, this.adapterConstructor);
    }
    return server;
  }

  override async close(server: Server): Promise<void> {
    this.closed = true;
    this.createdServers.delete(server as SocketServerWithNamespaces);
    await super.close(server);
    await this.closeRedisClients();
  }

  async closeRedisClients(): Promise<void> {
    if (this.closeInFlight) {
      return this.closeInFlight;
    }
    this.closed = true;
    this.clearReconnectTimer();
    const clients = [this.pubClient, this.subClient].filter((c): c is Redis => c !== null);
    this.pubClient = null;
    this.subClient = null;
    this.adapterConstructor = null;
    this.mode = 'memory-fallback';
    this.closeInFlight = Promise.allSettled(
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
            new Promise((resolve) => setTimeout(resolve, 1_500)),
          ]);
        } catch {
          client.disconnect(false);
        }
      }),
    )
      .then(() => undefined)
      .finally(() => {
        this.closeInFlight = null;
      });
    return this.closeInFlight;
  }
}
