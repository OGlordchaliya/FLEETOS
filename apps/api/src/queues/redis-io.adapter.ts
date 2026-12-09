import { INestApplicationContext, Logger } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type Redis from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';
import { RedisService } from '../queues/redis.service';

export class RedisIoAdapter extends IoAdapter {
  private readonly logger = new Logger(RedisIoAdapter.name);
  private adapterConstructor: ReturnType<typeof createAdapter> | null = null;
  private pubClient: Redis | null = null;
  private subClient: Redis | null = null;

  constructor(
    appOrHttpServer: INestApplicationContext,
    private readonly redisService: RedisService,
  ) {
    super(appOrHttpServer);
  }

  async connectToRedis(): Promise<boolean> {
    if (!this.redisService.isConfigured()) {
      return false;
    }

    const pub = this.redisService.createClient('ws-pub');
    const sub = this.redisService.createClient('ws-sub');
    if (!pub || !sub) {
      return false;
    }

    try {
      await Promise.all([pub.connect(), sub.connect()]);
      this.pubClient = pub;
      this.subClient = sub;
      this.adapterConstructor = createAdapter(pub, sub);
      this.logger.log('Socket.IO Redis pub/sub adapter connected for /telemetry scaling.');
      return true;
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Unknown error';
      this.logger.warn(`Socket.IO Redis adapter unavailable, falling back to single-node memory: ${msg}`);
      pub.disconnect(false);
      sub.disconnect(false);
      return false;
    }
  }

  override createIOServer(port: number, options?: ServerOptions): unknown {
    const server = super.createIOServer(port, options) as {
      adapter?: (fn: ReturnType<typeof createAdapter>) => void;
    };
    if (this.adapterConstructor && typeof server?.adapter === 'function') {
      server.adapter(this.adapterConstructor);
    }
    return server;
  }

  override async close(server: Server): Promise<void> {
    await super.close(server);
    await this.closeRedisClients();
  }

  async closeRedisClients(): Promise<void> {
    const clients = [this.pubClient, this.subClient].filter((c): c is Redis => c !== null);
    this.pubClient = null;
    this.subClient = null;
    this.adapterConstructor = null;
    await Promise.allSettled(
      clients.map((client) => (client.status === 'end' ? Promise.resolve() : client.quit())),
    );
  }
}
