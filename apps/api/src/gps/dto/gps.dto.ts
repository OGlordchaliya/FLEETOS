import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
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
