import { Module } from '@nestjs/common';
import { QueuesCoreModule } from '../queues/queues-core.module';
import { QueuesModule } from '../queues/queues.module';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

@Module({
  imports: [QueuesCoreModule, QueuesModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
