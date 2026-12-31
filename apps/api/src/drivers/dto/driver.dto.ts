import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEmail, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

export class CreateDriverDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Optional organization member User ID to bind driver login identity.' })
  @IsOptional()
  @IsUUID()
  userId?: string | null;

  @ApiProperty({ example: 'DRV-001' })
  @IsString()
  @MinLength(2)
  @MaxLength(60)
  employeeId!: string;

  @ApiProperty({ example: 'Rohan Sharma' })
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  fullName!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;

  @ApiPropertyOptional({ example: 'MH1220210045678' })
  @IsOptional()
  @IsString()
  @MinLength(4)
  @MaxLength(80)
  licenceNumber?: string | null;

  @ApiPropertyOptional({ example: 'HGV' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  licenceCategory?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  licenceExpiry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  emergencyContact?: string;
}

export class UpdateDriverDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Optional organization member User ID to bind driver login identity (null unbinds).' })
  @IsOptional()
  @IsUUID()
  userId?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  fullName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  email?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(4)
  @MaxLength(80)
  licenceNumber?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(40)
  licenceCategory?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsDateString()
  licenceExpiry?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(160)
  emergencyContact?: string;

  @ApiPropertyOptional({ example: 'ACTIVE' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  employmentStatus?: string;

  @ApiPropertyOptional({ example: 'AVAILABLE' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  availabilityStatus?: string;
}
