import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsEnum, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  CompletenessIssueSeverity,
  DataOrigin,
  type InboxItemCategory,
  type InboxSortField,
} from '@fleetos/shared-types';

const INBOX_CATEGORIES: InboxItemCategory[] = [
  'UNMAPPED_GPS',
  'VEHICLE_WITHOUT_DRIVER',
  'VEHICLE_WITHOUT_GPS',
  'DRIVER_UNASSIGNED',
  'TRIP_UNASSIGNED',
  'INCOMPLETE_RECORD',
];

const INBOX_ENTITY_TYPES = ['GPS_DEVICE', 'VEHICLE', 'DRIVER', 'TRIP'] as const;
const INBOX_SORT_FIELDS: InboxSortField[] = [
  'severity',
  'title',
  'category',
  'entityType',
  'dataOrigin',
];

export class InboxQueryDto {
  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(10000)
  page?: number;

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;

  @ApiPropertyOptional({ enum: INBOX_CATEGORIES })
  @IsOptional()
  @IsIn(INBOX_CATEGORIES)
  category?: InboxItemCategory;

  @ApiPropertyOptional({ enum: INBOX_ENTITY_TYPES })
  @IsOptional()
  @IsIn(INBOX_ENTITY_TYPES)
  entityType?: (typeof INBOX_ENTITY_TYPES)[number];

  @ApiPropertyOptional({ enum: CompletenessIssueSeverity })
  @IsOptional()
  @IsEnum(CompletenessIssueSeverity)
  severity?: CompletenessIssueSeverity;

  @ApiPropertyOptional({ enum: DataOrigin })
  @IsOptional()
  @IsEnum(DataOrigin)
  dataOrigin?: DataOrigin;

  @ApiPropertyOptional({ description: 'Search substring matching title, subtitle, or message' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  search?: string;

  @ApiPropertyOptional({ enum: INBOX_SORT_FIELDS, default: 'severity' })
  @IsOptional()
  @IsIn(INBOX_SORT_FIELDS)
  sortBy?: InboxSortField;

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  sortOrder?: 'asc' | 'desc';
}
