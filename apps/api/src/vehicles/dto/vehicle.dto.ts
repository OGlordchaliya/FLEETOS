import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { FuelType, VehicleStatus } from '@fleetos/shared-types';

export class CreateVehicleDto {
  @ApiProperty({ example: 'MH-12-AB-4321' })
  @IsString()
  @MinLength(2)
  @MaxLength(40)
  registrationNumber!: string;

  @ApiProperty({ example: 'Convoy Hauler 01' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ example: 'Heavy Truck' })
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  vehicleType!: string;

  @ApiProperty({ example: 'Tata Motors' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  manufacturer!: string;

  @ApiProperty({ example: 'Prima 5530.S' })
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  model!: string;

  @ApiProperty({ example: 2024 })
  @IsInt()
  @Min(1950)
  @Max(2100)
  year!: number;

  @ApiPropertyOptional({ enum: FuelType, default: FuelType.DIESEL })
  @IsOptional()
  @IsEnum(FuelType)
  fuelType?: FuelType;

  @ApiPropertyOptional({ example: 15240.5 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  odometerKm?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  insurancePolicyNo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  insuranceExpiry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  registrationExpiry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  fitnessExpiry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  permitExpiry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  pollutionExpiry?: string;
}

export class UpdateVehicleDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional({ enum: VehicleStatus })
  @IsOptional()
  @IsEnum(VehicleStatus)
  status?: VehicleStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  odometerKm?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(80)
  insurancePolicyNo?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  insuranceExpiry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  registrationExpiry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  fitnessExpiry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  permitExpiry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  pollutionExpiry?: string;
}

export class AssignDriverDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  driverId!: string;
}
