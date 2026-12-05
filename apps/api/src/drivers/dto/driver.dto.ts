import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEmail, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

export class CreateDriverDto {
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

  @ApiProperty({ example: 'MH1220210045678' })
  @IsString()
  @MinLength(4)
  @MaxLength(80)
  licenceNumber!: string;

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
  @IsDateString()
  licenceExpiry?: string;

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
