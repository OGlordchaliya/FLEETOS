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
import { TripStatus } from '@fleetos/shared-types';

export class CreateRouteDto {
  @ApiProperty({ example: 'Mumbai - Pune Express Corridor' })
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  name!: string;

  @ApiProperty({ example: 'Bhiwandi Hub, Mumbai' })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  originLabel!: string;

  @ApiProperty({ example: 'Chakan Industrial Hub, Pune' })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  destinationLabel!: string;

  @ApiPropertyOptional({ example: 155.4 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  plannedDistanceKm?: number;

  @ApiPropertyOptional({ example: 210 })
  @IsOptional()
  @IsInt()
  @Min(1)
  estimatedDurationMin?: number;
}

export class CreateTripDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  routeId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  vehicleId?: string | null;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  driverId?: string | null;

  @ApiProperty({ example: 'Bhiwandi Hub, Mumbai' })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  origin!: string;

  @ApiProperty({ example: 'Chakan Industrial Hub, Pune' })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  destination!: string;

  @ApiProperty()
  @IsDateString()
  plannedDeparture!: string;

  @ApiProperty()
  @IsDateString()
  expectedArrival!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  notes?: string;
}

export class UpdateTripStatusDto {
  @ApiProperty({ enum: TripStatus })
  @IsEnum(TripStatus)
  status!: TripStatus;

  @ApiPropertyOptional({ example: 152.3 })
  @IsOptional()
  @IsNumber()
  @Min(0)
  distanceTravelledKm?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(400)
  notes?: string;

  @ApiPropertyOptional({ description: 'Optional optimistic locking version from TripView' })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}

export class AssignTripDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  vehicleId?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  @IsOptional()
  @IsUUID()
  driverId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(400)
  notes?: string;

  @ApiPropertyOptional({ description: 'Optional optimistic locking version from TripView' })
  @IsOptional()
  @IsInt()
  @Min(1)
  expectedVersion?: number;
}
