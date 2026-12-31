import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBase64,
  IsBoolean,
  IsEnum,
  IsObject,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { ImportEntityType, ImportSourceFormat } from '@fleetos/shared-types';

export class PreviewImportDto {
  @ApiProperty({ enum: ImportEntityType })
  @IsEnum(ImportEntityType)
  entityType!: ImportEntityType;

  @ApiProperty({ enum: ImportSourceFormat })
  @IsEnum(ImportSourceFormat)
  sourceFormat!: ImportSourceFormat;

  @ApiProperty({ example: 'fleet-vehicles.csv' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName!: string;

  @ApiProperty({ description: 'Base64-encoded CSV or XLSX payload (max 5 MB decoded).' })
  @IsBase64()
  @MinLength(4)
  @MaxLength(7_500_000)
  contentBase64!: string;

  @ApiPropertyOptional({
    description: 'Optional targetField -> sourceColumnHeader mapping override.',
    example: { registrationNumber: 'Reg No', name: 'Truck Name' },
  })
  @IsOptional()
  @IsObject()
  columnMapping?: Record<string, string>;
}

export class ExecuteImportDto {
  @ApiPropertyOptional({
    default: true,
    description: 'Skip rows flagged as DUPLICATE instead of failing with Conflict.',
  })
  @IsOptional()
  @IsBoolean()
  skipDuplicates?: boolean;
}
