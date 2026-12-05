import { Body, Controller, HttpCode, HttpStatus, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AiQueryResponse, AuthContext, PermissionCode } from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { AiAssistantService } from './ai-assistant.service';
import { AiQueryDto } from './dto/ai.dto';

@ApiTags('AI Fleet Assistant')
@ApiBearerAuth()
@Controller('ai')
export class AiController {
  constructor(private readonly aiAssistantService: AiAssistantService) {}

  @Post('query')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PermissionCode.AI_QUERY)
  @ApiOperation({ summary: 'Query authorized organization fleet data using controlled backend tools' })
  async query(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: AiQueryDto,
  ): Promise<AiQueryResponse> {
    return this.aiAssistantService.answerQuery(auth, dto.question);
  }
}
