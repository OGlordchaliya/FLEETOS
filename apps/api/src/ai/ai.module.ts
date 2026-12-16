import { Module } from '@nestjs/common';
import { QueuesCoreModule } from '../queues/queues-core.module';
import { AiAssistantService } from './ai-assistant.service';
import { AiController } from './ai.controller';
import { AiQuotaService } from './ai-quota.service';
import { AiToolRegistry } from './ai-tool-registry';
import { LlmOrchestratorService } from './llm-provider.interface';

@Module({
  imports: [QueuesCoreModule],
  controllers: [AiController],
  providers: [AiAssistantService, AiToolRegistry, LlmOrchestratorService, AiQuotaService],
  exports: [AiAssistantService, AiToolRegistry, LlmOrchestratorService, AiQuotaService],
})
export class AiModule {}
