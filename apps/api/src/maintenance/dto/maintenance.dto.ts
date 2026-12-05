import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { MaintenanceStatus, MaintenanceType } from '@fleetos/shared-types';

export class CreateMaintenanceScheduleDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  vehicleId!: string;

  @ApiProperty({ example: '10,000 km Engine Oil & Filter Service' })
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  title!: string;

  @ApiPropertyOptional({ example: 10000 })
  @IsOptional()
  @IsInt()
  @Min(100)
  intervalKm?: number;

  @ApiPropertyOptional({ example: 180 })
  @IsOptional()
  @IsInt()
  @Min(1)
  intervalDays?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  nextDueOdometerKm?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  nextDueDate?: string;
}

export class CreateMaintenanceRecordDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  vehicleId!: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  scheduleId?: string;

  @ApiProperty({ enum: MaintenanceType })
  @IsEnum(MaintenanceType)
  type!: MaintenanceType;

  @ApiPropertyOptional({ enum: MaintenanceStatus, default: MaintenanceStatus.COMPLETED })
  @IsOptional()
  @IsEnum(MaintenanceStatus)
  status?: MaintenanceStatus;

  @ApiProperty({ example: 'Replaced front brake pads and inspected rotors' })
  @IsString()
  @MinLength(3)
  @MaxLength(500)
  description!: string;

  @ApiPropertyOptional({ example: 'FleetCare Authorized Garage' })
  @IsOptional()
  @IsString()
  @MaxLength(160)
  serviceProvider?: string;

  @ApiProperty({ example: 180 })
  @IsNumber()
  @Min(0)
  partsCost!: number;

  @ApiProperty({ example: 95 })
  @IsNumber()
  @Min(0)
  laborCost!: number;

  @ApiPropertyOptional({ example: 4.5 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  downtimeHours?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  servicedAt?: string;
}
