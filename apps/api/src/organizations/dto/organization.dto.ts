import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { DistanceUnit } from '@prisma/client';
import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Role, type UpdateOrganizationProfileRequest } from '@fleetos/shared-types';

export class SwitchOrganizationDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  organizationId!: string;
}

export class CreateInvitationDto {
  @ApiProperty({ example: 'dispatcher@acme-logistics.com' })
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @ApiProperty({ enum: Role, example: Role.DISPATCHER })
  @IsEnum(Role)
  role!: Role;
}

export class AcceptInvitationDto {
  @ApiProperty()
  @IsString()
  @MinLength(20)
  @MaxLength(512)
  token!: string;
}

export class UpdateMemberRoleDto {
  @ApiProperty({ enum: Role, example: Role.FLEET_MANAGER })
  @IsEnum(Role)
  role!: Role;
}

export class UpdateOrganizationProfileDto implements UpdateOrganizationProfileRequest {
  @ApiPropertyOptional({ example: 'Acme Logistics Pvt Ltd' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  name?: string;

  @ApiPropertyOptional({ example: 'Asia/Kolkata' })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ example: 'INR' })
  @IsOptional()
  @IsString()
  @Length(3, 8)
  @Matches(/^[A-Za-z]{3}$/, { message: 'Currency must be a 3-letter ISO code (e.g., USD, EUR, INR).' })
  currency?: string;

  @ApiPropertyOptional({ enum: DistanceUnit })
  @IsOptional()
  @IsEnum(DistanceUnit)
  distanceUnit?: 'KM' | 'MI';

  @ApiPropertyOptional({ example: 'ops@acme-logistics.com' })
  @IsOptional()
  @IsEmail()
  @MaxLength(320)
  contactEmail?: string | null;

  @ApiPropertyOptional({ example: '+91-22-5555-0100' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  contactPhone?: string | null;

  @ApiPropertyOptional({ example: 'IN' })
  @IsOptional()
  @IsString()
  @Length(2, 8)
  @Matches(/^[A-Za-z]{2,8}$/, { message: 'Country code must be 2-8 letters.' })
  countryCode?: string | null;

  @ApiPropertyOptional({ example: 40 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  fleetSizeTarget?: number | null;

  @ApiPropertyOptional({ description: 'Hide or restore the onboarding checklist banner for this organization.' })
  @IsOptional()
  @IsBoolean()
  dismissOnboarding?: boolean;
}
