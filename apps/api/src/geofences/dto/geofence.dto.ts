import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  GeofencePoint,
  GeofenceShapeType,
  GeofenceZoneType,
} from '@fleetos/shared-types';

export class GeofencePointDto implements GeofencePoint {
  @ApiProperty()
  @IsNumber()
  @Min(-90)
  @Max(90)
  lat!: number;

  @ApiProperty()
  @IsNumber()
  @Min(-180)
  @Max(180)
  lng!: number;
}

export class CreateGeofenceDto {
  @ApiProperty({ example: 'Mumbai Central Depot' })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name!: string;

  @ApiProperty({ enum: GeofenceZoneType, default: GeofenceZoneType.DEPOT })
  @IsEnum(GeofenceZoneType)
  zoneType!: GeofenceZoneType;

  @ApiProperty({ enum: GeofenceShapeType })
  @IsEnum(GeofenceShapeType)
  shapeType!: GeofenceShapeType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(-90)
  @Max(90)
  centerLat?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(-180)
  @Max(180)
  centerLng?: number;

  @ApiPropertyOptional({ example: 500 })
  @IsOptional()
  @IsNumber()
  @Min(10)
  @Max(500_000)
  radiusMeters?: number;

  @ApiPropertyOptional({ type: [GeofencePointDto] })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(3)
  @ValidateNested({ each: true })
  @Type(() => GeofencePointDto)
  polygonPoints?: GeofencePointDto[];

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isEnabled?: boolean;
}

export class AssignGeofenceVehiclesDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsUUID('4', { each: true })
  vehicleIds!: string[];
}
