import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuditLogSummary,
  AuthContext,
  OnboardingStatusView,
  OrganizationSummary,
  PermissionCode,
  SubscriptionEntitlementsView,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import {
  AcceptInvitationDto,
  CreateInvitationDto,
  SwitchOrganizationDto,
  UpdateMemberRoleDto,
  UpdateOrganizationProfileDto,
} from './dto/organization.dto';
import {
  OrganizationInvitationView,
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

  @Patch('current')
  @RequirePermissions(PermissionCode.ORG_MANAGE)
  @ApiOperation({ summary: 'Update tenant organization profile, locale, and onboarding state' })
  async updateCurrent(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: UpdateOrganizationProfileDto,
  ): Promise<OrganizationSummary> {
    return this.organizationsService.updateOrganizationProfile(auth, dto);
  }

  @Get('onboarding')
  @RequirePermissions(PermissionCode.ORG_READ)
  @ApiOperation({ summary: 'Compute real database-backed customer onboarding checklist & progress' })
  async getOnboardingStatus(@CurrentAuth() auth: AuthContext): Promise<OnboardingStatusView> {
    return this.organizationsService.getOnboardingStatus(auth);
  }

  @Get('entitlements')
  @RequirePermissions(PermissionCode.ORG_READ)
  @ApiOperation({ summary: 'Get active subscription limits and usage counts' })
  async getEntitlements(@CurrentAuth() auth: AuthContext): Promise<SubscriptionEntitlementsView> {
    return this.organizationsService.getEntitlements(auth);
  }

  @Get('members')
  @RequirePermissions(PermissionCode.USERS_READ)
  @ApiOperation({ summary: 'List members within the active tenant organization' })
  async listMembers(@CurrentAuth() auth: AuthContext): Promise<OrganizationMemberView[]> {
    return this.organizationsService.listMembers(auth);
  }

  @Patch('members/:membershipId/role')
  @RequirePermissions(PermissionCode.USERS_MANAGE)
  @ApiOperation({ summary: 'Update a tenant member role (blocks demoting last active ORG_OWNER)' })
  async updateMemberRole(
    @CurrentAuth() auth: AuthContext,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
    @Body() dto: UpdateMemberRoleDto,
  ): Promise<OrganizationMemberView> {
    return this.organizationsService.updateMemberRole(auth, membershipId, dto.role);
  }

  @Delete('members/:membershipId')
  @RequirePermissions(PermissionCode.USERS_MANAGE)
  @ApiOperation({ summary: 'Suspend an organization member (blocks suspending last active ORG_OWNER)' })
  async suspendMember(
    @CurrentAuth() auth: AuthContext,
    @Param('membershipId', ParseUUIDPipe) membershipId: string,
  ): Promise<{ membershipId: string; status: string }> {
    return this.organizationsService.suspendMember(auth, membershipId);
  }

  @Get('invitations')
  @RequirePermissions(PermissionCode.USERS_READ)
  @ApiOperation({ summary: 'List organization invitations' })
  async listInvitations(@CurrentAuth() auth: AuthContext): Promise<OrganizationInvitationView[]> {
    return this.organizationsService.listInvitations(auth);
  }

  @Post('invitations')
  @RequirePermissions(PermissionCode.USERS_MANAGE)
  @ApiOperation({ summary: 'Create a tenant-scoped organization invitation within plan quota' })
  async createInvitation(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateInvitationDto,
  ): Promise<OrganizationInvitationView> {
    return this.organizationsService.createInvitation(auth, dto);
  }

  @Post('invitations/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept an organization invitation for the authenticated user email' })
  async acceptInvitation(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: AcceptInvitationDto,
  ): Promise<{ accepted: boolean; organizationId: string }> {
    return this.organizationsService.acceptInvitation(auth, dto.token);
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
