import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsPositive,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';
import { FuelDataSource } from '@fleetos/shared-types';

export class CreateFuelRecordDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  vehicleId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  driverId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  recordedAt?: string;

  @ApiProperty({ example: 64.5 })
  @IsNumber()
  @IsPositive()
  liters!: number;

  @ApiProperty({ example: 98.2 })
  @IsNumber()
  @Min(0)
  costAmount!: number;

  @ApiPropertyOptional({ example: 'USD' })
  @IsOptional()
  @IsString()
  @MaxLength(8)
  currency?: string;

  @ApiProperty({ example: 42310 })
  @IsNumber()
  @Min(0)
  odometerKm!: number;

  @ApiPropertyOptional({ example: 'Highway Fuel Plaza #4' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  stationName?: string;

  @ApiPropertyOptional({ enum: FuelDataSource, default: FuelDataSource.MANUAL_ENTRY })
  @IsOptional()
  @IsEnum(FuelDataSource)
  dataSource?: FuelDataSource;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isEstimated?: boolean;
}
