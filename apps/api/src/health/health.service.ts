import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { QueueDriver } from '../queues/queue.constants';
import { RedisService } from '../queues/redis.service';

export interface HealthStatus {
  status: 'ok';
  service: string;
  version: string;
  environment: string;
  timestamp: string;
}

export interface ReadinessStatus {
  status: 'ready' | 'degraded';
  database: 'connected' | 'disconnected';
  queueDriver: QueueDriver;
  redis: 'connected' | 'disconnected' | 'not_configured';
  timestamp: string;
}

@Injectable()
export class HealthService {
  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly redisService?: RedisService,
  ) {}

  getStatus(): HealthStatus {
    return {
      status: 'ok',
      service: 'fleetos-api',
      version: '0.1.0',
      environment: process.env.NODE_ENV ?? 'development',
      timestamp: new Date().toISOString(),
    };
  }

  async getReadiness(): Promise<ReadinessStatus> {
    const dbReady = this.prisma ? await this.prisma.isDatabaseReady() : false;
    const queueDriver = this.redisService?.getConfig().driver ?? 'inline';
    const redisReport = this.redisService ? await this.redisService.ping() : null;

    let redisStatus: ReadinessStatus['redis'] = 'not_configured';
    if (redisReport?.configured) {
      redisStatus = redisReport.healthy ? 'connected' : 'disconnected';
    }

    const queueReady = queueDriver !== 'bullmq' || redisStatus === 'connected';

    return {
      status: dbReady && queueReady ? 'ready' : 'degraded',
      database: dbReady ? 'connected' : 'disconnected',
      queueDriver,
      redis: redisStatus,
      timestamp: new Date().toISOString(),
    };
  }
}
