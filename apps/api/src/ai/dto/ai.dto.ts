import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength, MinLength } from 'class-validator';
import type { AiQueryRequest } from '@fleetos/shared-types';

export class AiQueryDto implements AiQueryRequest {
  @ApiProperty({ example: 'Which vehicles are currently inactive?' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  question!: string;
}
