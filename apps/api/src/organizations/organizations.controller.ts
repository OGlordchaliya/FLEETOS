import { Body, Controller, Get, HttpCode, HttpStatus, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuditLogSummary,
  AuthContext,
  OrganizationSummary,
  PermissionCode,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { SwitchOrganizationDto } from './dto/organization.dto';
import {
  OrganizationMemberView,
  OrganizationsService,
  SwitchOrganizationResult,
} from './organizations.service';

@ApiTags('Organizations')
@ApiBearerAuth()
@Controller('organizations')
export class OrganizationsController {
  constructor(private readonly organizationsService: OrganizationsService) {}

  @Get('current')
  @RequirePermissions(PermissionCode.ORG_READ)
  @ApiOperation({ summary: 'Get active tenant organization profile' })
  async getCurrent(@CurrentAuth() auth: AuthContext): Promise<OrganizationSummary> {
    return this.organizationsService.getCurrentOrganization(auth);
  }

  @Get('members')
  @RequirePermissions(PermissionCode.USERS_READ)
  @ApiOperation({ summary: 'List members within the active tenant organization' })
  async listMembers(@CurrentAuth() auth: AuthContext): Promise<OrganizationMemberView[]> {
    return this.organizationsService.listMembers(auth);
  }

  @Get('audit-logs')
  @RequirePermissions(PermissionCode.AUDIT_READ)
  @ApiOperation({ summary: 'List security audit logs for the active tenant organization' })
  async listAuditLogs(
    @CurrentAuth() auth: AuthContext,
    @Query('limit') limit?: string,
  ): Promise<AuditLogSummary[]> {
    const parsed = limit ? Number.parseInt(limit, 10) : 50;
    return this.organizationsService.listAuditLogs(auth, Number.isNaN(parsed) ? 50 : parsed);
  }

  @Post('switch')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Switch active organization for the current authenticated session' })
  async switchOrganization(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: SwitchOrganizationDto,
  ): Promise<SwitchOrganizationResult> {
    return this.organizationsService.switchOrganization(auth, dto.organizationId);
  }
}
