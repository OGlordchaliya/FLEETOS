import { Module } from '@nestjs/common';
import { QueuesCoreModule } from '../queues/queues-core.module';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

@Module({
  imports: [QueuesCoreModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
