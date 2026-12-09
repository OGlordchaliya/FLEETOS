import { Module } from '@nestjs/common';
import { RedisService } from './redis.service';
import { TelemetryQueueService } from './telemetry-queue.service';

@Module({
  providers: [RedisService, TelemetryQueueService],
  exports: [RedisService, TelemetryQueueService],
})
export class QueuesCoreModule {}
