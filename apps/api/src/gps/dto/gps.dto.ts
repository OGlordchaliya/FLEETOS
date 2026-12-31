import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsISO8601,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { HardwareOwnershipMode } from '@fleetos/shared-types';

export class CreateIntegrationConfigDto {
  @ApiProperty({ example: 'GENERIC_WEBHOOK' })
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  providerCode!: string;

  @ApiProperty({ example: 'Primary Fleet Telematics Gateway' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: HardwareOwnershipMode, default: HardwareOwnershipMode.CUSTOMER_OWNED })
  @IsEnum(HardwareOwnershipMode)
  ownershipMode!: HardwareOwnershipMode;

  @ApiProperty({ type: Object, description: 'Provider credentials encrypted via AES-256-GCM' })
  @IsObject()
  credentials!: Record<string, unknown>;
}

export class UpdateIntegrationCredentialsDto {
  @ApiProperty({ type: Object, description: 'Updated provider credentials encrypted via AES-256-GCM' })
  @IsObject()
  credentials!: Record<string, unknown>;
}

export class RegisterGpsDeviceDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  integrationConfigId!: string;

  @ApiProperty({ example: 'DEV-MH12-0091' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  deviceIdentifier!: string;

  @ApiPropertyOptional({ example: '356938035643809' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  imeiOrSerial?: string;

  @ApiPropertyOptional({ example: 'Teltonika FMB920' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  hardwareModel?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vehicleId?: string;
}

export class PairGpsDeviceDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  vehicleId!: string;

  @ApiPropertyOptional({
    description:
      'When true, links pre-existing unassigned telemetry from this device to the paired vehicle and seeds VehicleLocation from latest device snapshot.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  reconcileUnassignedTelemetry?: boolean;

  @ApiPropertyOptional({
    description: 'Optional ISO 8601 cutoff limiting historical unassigned telemetry reconciliation.',
  })
  @IsOptional()
  @IsISO8601()
  reconcileFrom?: string;
}

export class SimulatorTickDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  deviceId!: string;

  @ApiProperty({ example: 19.076 })
  @IsNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @ApiProperty({ example: 72.8777 })
  @IsNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;

  @ApiPropertyOptional({ example: 48.5 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(250)
  speedKmh?: number;

  @ApiPropertyOptional({ example: 90 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(360)
  heading?: number;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  ignitionOn?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  odometerKm?: number;
}

export class ViewportSpatialQueryDto {
  @ApiProperty({ example: 72.7 })
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  west!: number;

  @ApiProperty({ example: 18.8 })
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  south!: number;

  @ApiProperty({ example: 73.1 })
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  east!: number;

  @ApiProperty({ example: 19.3 })
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  north!: number;

  @ApiPropertyOptional({ default: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

export class NearbySpatialQueryDto {
  @ApiProperty({ example: 19.076 })
  @Type(() => Number)
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @ApiProperty({ example: 72.8777 })
  @Type(() => Number)
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;

  @ApiProperty({ example: 5000 })
  @Type(() => Number)
  @IsNumber()
  @Min(10)
  @Max(200_000)
  radiusMeters!: number;

  @ApiPropertyOptional({ default: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number;
}

export class VehiclePlaybackQueryDto {
  @ApiPropertyOptional({ description: 'ISO 8601 start timestamp' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ description: 'ISO 8601 end timestamp' })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ description: 'Cursor ISO 8601 recordedAt from previous page' })
  @IsOptional()
  @IsISO8601()
  cursorRecordedAt?: string;

  @ApiPropertyOptional({ default: 300 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  limit?: number;

  @ApiPropertyOptional({ enum: ['asc', 'desc'], default: 'desc' })
  @IsOptional()
  @IsIn(['asc', 'desc'])
  order?: 'asc' | 'desc';
}
