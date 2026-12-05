import { Module } from '@nestjs/common';
import { AiAssistantService } from './ai-assistant.service';
import { AiController } from './ai.controller';

@Module({
  controllers: [AiController],
  providers: [AiAssistantService],
  exports: [AiAssistantService],
})
export class AiModule {}
