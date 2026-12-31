import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsEmail,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { DistanceUnit } from '@prisma/client';
import type {
  LoginRequest,
  RefreshSessionRequest,
  RegisterRequest,
} from '@fleetos/shared-types';

export class RegisterDto implements RegisterRequest {
  @ApiProperty({ example: 'fleet.owner@acme-logistics.com' })
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @ApiProperty({ minLength: 12, maxLength: 128 })
  @IsString()
  @MinLength(12)
  @MaxLength(128)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/, {
    message:
      'Password must include uppercase, lowercase, digit, and special character.',
  })
  password!: string;

  @ApiProperty({ example: 'Aarav Mehta' })
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  fullName!: string;

  @ApiPropertyOptional({ example: '+1-555-0199' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  phone?: string;

  @ApiProperty({ example: 'Acme Logistics Pvt Ltd' })
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  organizationName!: string;

  @ApiPropertyOptional({ example: 'Asia/Kolkata' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  timezone?: string;

  @ApiPropertyOptional({ example: 'USD' })
  @IsOptional()
  @IsString()
  @Length(3, 8)
  @Matches(/^[A-Za-z]{3}$/, { message: 'Currency must be a 3-letter ISO code (e.g., USD, EUR, INR).' })
  currency?: string;

  @ApiPropertyOptional({ enum: ['KM', 'MI'], default: 'KM' })
  @IsOptional()
  @IsEnum(DistanceUnit)
  distanceUnit?: 'KM' | 'MI';

  @ApiPropertyOptional({ example: 'US' })
  @IsOptional()
  @IsString()
  @Length(2, 8)
  @Matches(/^[A-Za-z]{2,8}$/, { message: 'Country code must be 2-8 letters.' })
  countryCode?: string;

  @ApiPropertyOptional({ example: 25 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100000)
  fleetSizeTarget?: number;
}

export class LoginDto implements LoginRequest {
  @ApiProperty({ example: 'fleet.owner@acme-logistics.com' })
  @IsEmail()
  @MaxLength(320)
  email!: string;

  @ApiProperty()
  @IsString()
  @MinLength(1)
  @MaxLength(128)
  password!: string;

  @ApiPropertyOptional({ example: '123456' })
  @IsOptional()
  @IsString()
  @Matches(/^\d{6}$/, { message: 'TOTP code must be 6 digits.' })
  totpCode?: string;
}

export class RefreshDto implements RefreshSessionRequest {
  @ApiPropertyOptional({ description: 'Optional refresh token for mobile/non-cookie clients' })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  refreshToken?: string;
}

export class MfaVerifyDto {
  @ApiProperty({ example: '123456' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'TOTP code must be 6 digits.' })
  totpCode!: string;
}

export class PasswordResetRequestDto {
  @ApiProperty({ example: 'fleet.owner@acme-logistics.com' })
  @IsEmail()
  @MaxLength(320)
  email!: string;
}

export class PasswordResetConfirmDto {
  @ApiProperty()
  @IsString()
  @MinLength(20)
  @MaxLength(512)
  token!: string;

  @ApiProperty({ minLength: 12, maxLength: 128 })
  @IsString()
  @MinLength(12)
  @MaxLength(128)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).+$/, {
    message:
      'Password must include uppercase, lowercase, digit, and special character.',
  })
  newPassword!: string;
}

export class VerifyEmailConfirmDto {
  @ApiProperty()
  @IsString()
  @MinLength(20)
  @MaxLength(512)
  token!: string;
}
