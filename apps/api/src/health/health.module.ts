import { Module } from '@nestjs/common';
import { DocumentsModule } from '../documents/documents.module';
import { QueuesCoreModule } from '../queues/queues-core.module';
import { QueuesModule } from '../queues/queues.module';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

@Module({
  imports: [QueuesCoreModule, QueuesModule, DocumentsModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class HealthModule {}
