import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsEnum, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import { Role } from '@fleetos/shared-types';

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
