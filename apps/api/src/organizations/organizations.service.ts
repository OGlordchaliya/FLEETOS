import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { MembershipStatus, OrganizationStatus, RoleCode } from '@prisma/client';
import {
  AuditLogSummary,
  AuthContext,
  OnboardingStatusView,
  OnboardingStepView,
  OrganizationSummary,
  Role,
  SubscriptionEntitlementsView,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { assertValidIanaTimezone, AuthService } from '../auth/auth.service';
import { getSecurityConfig } from '../common/config/security.config';
import { EncryptionService } from '../common/crypto/encryption.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { MailerService } from '../notifications/mailer.service';
import { PrismaService } from '../prisma/prisma.service';
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';
import { CreateInvitationDto, UpdateOrganizationProfileDto } from './dto/organization.dto';

export interface OrganizationMemberView {
  membershipId: string;
  userId: string;
  email: string;
  fullName: string;
  role: Role;
  status: string;
  joinedAt: string;
}

export interface OrganizationInvitationView {
  id: string;
  email: string;
  role: Role;
  expiresAt: string;
  acceptedAt: string | null;
  createdAt: string;
  emailDeliveryStatus?: 'sent' | 'not_configured' | 'failed';
}

export interface SwitchOrganizationResult {
  accessToken: string;
  expiresInSeconds: number;
  activeOrganization: OrganizationSummary;
  role: Role;
}

@Injectable()
export class OrganizationsService {
  private readonly logger = new Logger(OrganizationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly auditService: AuditService,
    private readonly entitlementService: EntitlementService,
    private readonly encryptionService: EncryptionService,
    @Optional() private readonly mailerService?: MailerService,
  ) {}

  private toOrgSummary(org: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    currency: string;
    distanceUnit: 'KM' | 'MI';
    contactEmail?: string | null;
    contactPhone?: string | null;
    countryCode?: string | null;
    fleetSizeTarget?: number | null;
    onboardingCompletedAt?: Date | null;
    onboardingDismissedAt?: Date | null;
  }): OrganizationSummary {
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      timezone: org.timezone,
      currency: org.currency,
      distanceUnit: org.distanceUnit,
      contactEmail: org.contactEmail ?? null,
      contactPhone: org.contactPhone ?? null,
      countryCode: org.countryCode ?? null,
      fleetSizeTarget: org.fleetSizeTarget ?? null,
      onboardingCompletedAt: org.onboardingCompletedAt?.toISOString() ?? null,
      onboardingDismissedAt: org.onboardingDismissedAt?.toISOString() ?? null,
    };
  }

  async getCurrentOrganization(auth: AuthContext): Promise<OrganizationSummary> {
    const org = await this.prisma.runInTenantTransaction(auth.organizationId, (tx) =>
      tx.organization.findUnique({
        where: { id: auth.organizationId },
      }),
    );
    if (!org) {
      throw new NotFoundException('Organization not found.');
    }

    return this.toOrgSummary(org);
  }

  async updateOrganizationProfile(
    auth: AuthContext,
    dto: UpdateOrganizationProfileDto,
  ): Promise<OrganizationSummary> {
    const timezone = dto.timezone !== undefined ? assertValidIanaTimezone(dto.timezone) : undefined;
    const currency = dto.currency !== undefined ? dto.currency.trim().toUpperCase() : undefined;
    const countryCode =
      dto.countryCode !== undefined
        ? dto.countryCode === null
          ? null
          : dto.countryCode.trim().toUpperCase()
        : undefined;

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.organization.findUnique({
        where: { id: auth.organizationId },
      });
      if (!existing) {
        throw new NotFoundException('Organization not found.');
      }

      const updated = await tx.organization.update({
        where: { id: auth.organizationId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(timezone !== undefined ? { timezone } : {}),
          ...(currency !== undefined ? { currency } : {}),
          ...(dto.distanceUnit !== undefined ? { distanceUnit: dto.distanceUnit } : {}),
          ...(dto.contactEmail !== undefined
            ? { contactEmail: dto.contactEmail === null ? null : dto.contactEmail.trim().toLowerCase() }
            : {}),
          ...(dto.contactPhone !== undefined
            ? { contactPhone: dto.contactPhone === null ? null : dto.contactPhone.trim() || null }
            : {}),
          ...(countryCode !== undefined ? { countryCode } : {}),
          ...(dto.fleetSizeTarget !== undefined ? { fleetSizeTarget: dto.fleetSizeTarget } : {}),
          ...(dto.dismissOnboarding === true ? { onboardingDismissedAt: new Date() } : {}),
          ...(dto.dismissOnboarding === false ? { onboardingDismissedAt: null } : {}),
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'ORG_PROFILE_UPDATED',
          resourceType: 'Organization',
          resourceId: auth.organizationId,
          metadata: {
            updatedFields: Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined),
          },
        },
        tx,
      );

      return this.toOrgSummary(updated);
    });
  }

  async getOnboardingStatus(auth: AuthContext): Promise<OnboardingStatusView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const org = await tx.organization.findUnique({
        where: { id: auth.organizationId },
      });
      if (!org) {
        throw new NotFoundException('Organization not found.');
      }

      const [
        vehicleCount,
        driverCount,
        activeAssignmentCount,
        tripCount,
        routeCount,
        fuelCount,
        scheduleCount,
        memberCount,
        pendingInviteCount,
        gpsIntegrationCount,
        authUser,
      ] = await Promise.all([
        tx.vehicle.count({ where: { organizationId: auth.organizationId, archivedAt: null } }),
        tx.driver.count({ where: { organizationId: auth.organizationId, archivedAt: null } }),
        tx.vehicleAssignment.count({ where: { organizationId: auth.organizationId, isActive: true } }),
        tx.trip.count({ where: { organizationId: auth.organizationId } }),
        tx.route.count({ where: { organizationId: auth.organizationId } }),
        tx.fuelRecord.count({ where: { organizationId: auth.organizationId } }),
        tx.maintenanceSchedule.count({ where: { organizationId: auth.organizationId, isActive: true } }),
        tx.organizationMembership.count({
          where: { organizationId: auth.organizationId, status: MembershipStatus.ACTIVE },
        }),
        tx.organizationInvitation.count({
          where: {
            organizationId: auth.organizationId,
            acceptedAt: null,
            expiresAt: { gt: new Date() },
          },
        }),
        tx.integrationConfig.count({
          where: {
            organizationId: auth.organizationId,
            status: 'ACTIVE',
            provider: { code: { not: 'SIMULATOR' } },
          },
        }),
        typeof this.prisma.getAuthClient === 'function'
          ? this.prisma.getAuthClient().user.findUnique({
              where: { id: auth.userId },
              select: { mfaEnabled: true },
            })
          : Promise.resolve(null),
      ]);

      const profileConfigured = Boolean(
        org.contactEmail ||
          org.countryCode ||
          org.fleetSizeTarget ||
          org.timezone !== 'UTC' ||
          org.currency !== 'USD',
      );
      const hasOpsRecord = tripCount + routeCount + fuelCount + scheduleCount > 0;
      const teamOrSecurityReady =
        memberCount + pendingInviteCount >= 2 || Boolean(authUser?.mfaEnabled);

      const steps: OnboardingStepView[] = [
        {
          key: 'organization_profile',
          title: 'Configure Organization Profile & Locale',
          description: 'Confirm timezone, billing currency, distance unit (KM/MI), and operations contact details.',
          required: true,
          completed: profileConfigured,
          href: '/settings',
          ctaLabel: 'Configure Organization',
        },
        {
          key: 'first_vehicle',
          title: 'Add or Import Your First Vehicle',
          description: 'Register vehicles manually or bulk-import a fleet sheet via CSV or Excel.',
          required: true,
          completed: vehicleCount > 0,
          href: vehicleCount > 0 ? '/vehicles' : '/imports',
          ctaLabel: vehicleCount > 0 ? 'Manage Vehicles' : 'Import or Add Vehicle',
        },
        {
          key: 'first_driver',
          title: 'Add Your First Driver',
          description: 'Create driver profiles with licence numbers, expiry dates, or import your driver roster.',
          required: true,
          completed: driverCount > 0,
          href: '/drivers',
          ctaLabel: 'Add Driver',
        },
        {
          key: 'driver_assigned',
          title: 'Assign a Driver to a Vehicle',
          description: 'Bind one primary driver per active vehicle while preserving complete assignment history.',
          required: true,
          completed: activeAssignmentCount > 0,
          href: '/vehicles',
          ctaLabel: 'Assign Driver',
        },
        {
          key: 'first_dispatch_or_log',
          title: 'Record First Trip, Route, Fuel, or Maintenance Schedule',
          description: 'Operate FleetOS immediately using manual dispatches and logs—no GPS hardware needed first.',
          required: true,
          completed: hasOpsRecord,
          href: '/trips',
          ctaLabel: 'Create Trip or Log',
        },
        {
          key: 'team_or_security',
          title: 'Invite Team Members or Enable MFA',
          description: 'Invite dispatchers/managers with RBAC roles or secure your admin login with TOTP MFA.',
          required: true,
          completed: teamOrSecurityReady,
          href: '/users',
          ctaLabel: 'Manage Team & Roles',
        },
        {
          key: 'optional_gps',
          title: 'Connect GPS Provider (Optional)',
          description: 'Optionally onboard webhooks, Samsara, MyGeotab, or supported trackers when ready.',
          required: false,
          completed: gpsIntegrationCount > 0,
          href: '/integrations',
          ctaLabel: 'Configure GPS',
        },
      ];

      const requiredSteps = steps.filter((s) => s.required);
      const completedRequiredSteps = requiredSteps.filter((s) => s.completed).length;
      const totalRequiredSteps = requiredSteps.length;
      const isCompleted = completedRequiredSteps === totalRequiredSteps;
      let completedAt = org.onboardingCompletedAt;

      if (isCompleted && !completedAt) {
        completedAt = new Date();
        await tx.organization.update({
          where: { id: org.id },
          data: { onboardingCompletedAt: completedAt },
        });
      }

      return {
        organization: this.toOrgSummary({ ...org, onboardingCompletedAt: completedAt }),
        completedRequiredSteps,
        totalRequiredSteps,
        percentComplete: Math.round((completedRequiredSteps / Math.max(1, totalRequiredSteps)) * 100),
        isCompleted,
        completedAt: completedAt?.toISOString() ?? null,
        dismissedAt: org.onboardingDismissedAt?.toISOString() ?? null,
        steps,
      };
    });
  }

  async getEntitlements(auth: AuthContext): Promise<SubscriptionEntitlementsView> {
    return this.entitlementService.getEntitlements(auth.organizationId);
  }

  async listMembers(auth: AuthContext): Promise<OrganizationMemberView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const members = await tx.organizationMembership.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { joinedAt: 'asc' },
        select: {
          id: true,
          status: true,
          joinedAt: true,
          user: {
            select: {
              id: true,
              email: true,
              fullName: true,
            },
          },
          role: {
            select: { code: true },
          },
        },
      });

      return members.map((m) => ({
        membershipId: m.id,
        userId: m.user.id,
        email: m.user.email,
        fullName: m.user.fullName,
        role: m.role.code as unknown as Role,
        status: m.status,
        joinedAt: m.joinedAt.toISOString(),
      }));
    });
  }

  async createInvitation(
    auth: AuthContext,
    dto: CreateInvitationDto,
  ): Promise<OrganizationInvitationView> {
    if (dto.role === Role.PLATFORM_SUPER_ADMIN) {
      throw new ForbiddenException('Cannot invite users as Platform Super Admin.');
    }

    const normalizedEmail = dto.email.trim().toLowerCase();
    const rawToken = this.encryptionService.generateOpaqueToken(32);
    const tokenHash = this.encryptionService.hashOpaqueToken(rawToken);
    const expiresAt = new Date(Date.now() + 72 * 3600 * 1000);

    const created = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      await this.entitlementService.assertUserQuota(auth.organizationId, tx);

      const existingMember = await tx.organizationMembership.findFirst({
        where: {
          organizationId: auth.organizationId,
          user: { email: normalizedEmail },
        },
        select: { id: true },
      });
      if (existingMember) {
        throw new ConflictException('User is already a member of this organization.');
      }

      const roleCode = dto.role as unknown as RoleCode;
      const role = await tx.role.findUnique({ where: { code: roleCode } });
      if (!role) {
        throw new BadRequestException(
          `Role "${dto.role}" is not provisioned in the system catalog.`,
        );
      }

      const invitation = await tx.organizationInvitation.create({
        data: {
          organizationId: auth.organizationId,
          email: normalizedEmail,
          roleId: role.id,
          tokenHash,
          invitedById: auth.userId,
          expiresAt,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'ORG_INVITATION_CREATED',
          resourceType: 'OrganizationInvitation',
          resourceId: invitation.id,
          metadata: { invitedEmail: normalizedEmail, role: dto.role },
        },
        tx,
      );

      return {
        id: invitation.id,
        email: invitation.email,
        role: dto.role,
        expiresAt: invitation.expiresAt.toISOString(),
        acceptedAt: null,
        createdAt: invitation.createdAt.toISOString(),
      };
    });

    // Deliver single-use token strictly post-commit via MailerService (never logged or returned in plaintext).
    let emailDeliveryStatus: 'sent' | 'not_configured' | 'failed' = 'not_configured';
    if (this.mailerService?.isConfigured()) {
      try {
        const result = await this.mailerService.sendTransactionalEmail({
          to: created.email,
          subject: 'You have been invited to join FleetOS',
          textBody: `You have been invited with role ${dto.role}. Sign in with ${created.email} and accept using this single-use token (expires ${created.expiresAt}): ${rawToken}`,
        });
        emailDeliveryStatus = result.status;
      } catch (err) {
        this.logger.warn(
          `Invitation email dispatch failed: ${sanitizeConnectionErrorMessage(err)}`,
        );
        emailDeliveryStatus = 'failed';
      }
    }

    return {
      ...created,
      emailDeliveryStatus,
    };
  }

  async listInvitations(auth: AuthContext): Promise<OrganizationInvitationView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.organizationInvitation.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { createdAt: 'desc' },
        include: { role: true },
      });

      return rows.map((row) => ({
        id: row.id,
        email: row.email,
        role: row.role.code as unknown as Role,
        expiresAt: row.expiresAt.toISOString(),
        acceptedAt: row.acceptedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      }));
    });
  }

  async acceptInvitation(auth: AuthContext, rawToken: string): Promise<{ accepted: boolean; organizationId: string }> {
    const tokenHash = this.encryptionService.hashOpaqueToken(rawToken.trim());
    const invitation = await this.prisma.findInvitationByTokenHash(tokenHash);

    if (!invitation || invitation.acceptedAt !== null || invitation.expiresAt <= new Date()) {
      throw new BadRequestException('Invalid or expired organization invitation.');
    }

    if (invitation.email !== auth.email.toLowerCase()) {
      throw new ForbiddenException('Invitation email does not match the signed-in account.');
    }

    await this.prisma.runInTenantTransaction(invitation.organizationId, async (tx) => {
      if (typeof this.entitlementService?.assertSubscriptionActiveByOrgId === 'function') {
        await this.entitlementService.assertSubscriptionActiveByOrgId(invitation.organizationId, tx);
      }

      // Atomic single-use claim prevents concurrent invitation acceptance replay (AUDIT-NEW-01).
      const claimed = await tx.organizationInvitation.updateMany({
        where: {
          id: invitation.id,
          acceptedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { acceptedAt: new Date() },
      });
      if (claimed.count !== 1) {
        throw new BadRequestException('Invalid or expired organization invitation.');
      }

      await tx.organizationMembership.upsert({
        where: {
          organizationId_userId: {
            organizationId: invitation.organizationId,
            userId: auth.userId,
          },
        },
        update: {
          status: MembershipStatus.ACTIVE,
          roleId: invitation.roleId,
        },
        create: {
          organizationId: invitation.organizationId,
          userId: auth.userId,
          roleId: invitation.roleId,
          status: MembershipStatus.ACTIVE,
          invitedById: invitation.invitedById,
        },
      });

      await this.auditService.record(
        {
          organizationId: invitation.organizationId,
          actorUserId: auth.userId,
          action: 'ORG_INVITATION_ACCEPTED',
          resourceType: 'OrganizationInvitation',
          resourceId: invitation.id,
        },
        tx,
      );
    });

    return { accepted: true, organizationId: invitation.organizationId };
  }

  async updateMemberRole(
    auth: AuthContext,
    membershipId: string,
    newRole: Role,
  ): Promise<OrganizationMemberView> {
    if (newRole === Role.PLATFORM_SUPER_ADMIN) {
      throw new ForbiddenException('Cannot assign Platform Super Admin role within a tenant.');
    }

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const target = await tx.organizationMembership.findFirst({
        where: { id: membershipId, organizationId: auth.organizationId },
        include: {
          role: { select: { code: true } },
          user: { select: { id: true, email: true, fullName: true } },
        },
      });
      if (!target) {
        throw new NotFoundException('Organization member not found.');
      }

      const nextRoleCode = newRole as unknown as RoleCode;
      if (
        target.role.code === RoleCode.ORG_OWNER &&
        nextRoleCode !== RoleCode.ORG_OWNER &&
        target.status === MembershipStatus.ACTIVE
      ) {
        const ownerCount = await tx.organizationMembership.count({
          where: {
            organizationId: auth.organizationId,
            status: MembershipStatus.ACTIVE,
            role: { code: RoleCode.ORG_OWNER },
          },
        });
        if (ownerCount <= 1) {
          throw new BadRequestException('Cannot demote the last active ORG_OWNER of an organization.');
        }
      }

      const nextRole = await tx.role.findUnique({ where: { code: nextRoleCode } });
      if (!nextRole) {
        throw new BadRequestException(`Role "${newRole}" is not provisioned in the system catalog.`);
      }

      const updated = await tx.organizationMembership.update({
        where: { id: target.id },
        data: { roleId: nextRole.id },
        include: {
          role: { select: { code: true } },
          user: { select: { id: true, email: true, fullName: true } },
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'ORG_MEMBER_ROLE_UPDATED',
          resourceType: 'OrganizationMembership',
          resourceId: target.id,
          metadata: { previousRole: target.role.code, newRole },
        },
        tx,
      );

      return {
        membershipId: updated.id,
        userId: updated.user.id,
        email: updated.user.email,
        fullName: updated.user.fullName,
        role: updated.role.code as unknown as Role,
        status: updated.status,
        joinedAt: updated.joinedAt.toISOString(),
      };
    });
  }

  async suspendMember(
    auth: AuthContext,
    membershipId: string,
  ): Promise<{ membershipId: string; status: string }> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const target = await tx.organizationMembership.findFirst({
        where: { id: membershipId, organizationId: auth.organizationId },
        include: { role: { select: { code: true } } },
      });
      if (!target) {
        throw new NotFoundException('Organization member not found.');
      }

      if (target.role.code === RoleCode.ORG_OWNER && target.status === MembershipStatus.ACTIVE) {
        const ownerCount = await tx.organizationMembership.count({
          where: {
            organizationId: auth.organizationId,
            status: MembershipStatus.ACTIVE,
            role: { code: RoleCode.ORG_OWNER },
          },
        });
        if (ownerCount <= 1) {
          throw new BadRequestException('Cannot suspend the last active ORG_OWNER of an organization.');
        }
      }

      const updated = await tx.organizationMembership.update({
        where: { id: target.id },
        data: { status: MembershipStatus.SUSPENDED },
        select: { id: true, status: true },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'ORG_MEMBER_SUSPENDED',
          resourceType: 'OrganizationMembership',
          resourceId: target.id,
          metadata: { targetUserId: target.userId },
        },
        tx,
      );

      return { membershipId: updated.id, status: updated.status };
    });
  }

  async listAuditLogs(auth: AuthContext, limit = 50): Promise<AuditLogSummary[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 100);
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const logs = await tx.auditLog.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { createdAt: 'desc' },
        take: safeLimit,
        select: {
          id: true,
          organizationId: true,
          actorUserId: true,
          action: true,
          resourceType: true,
          resourceId: true,
          ipAddress: true,
          createdAt: true,
        },
      });

      return logs.map((entry) => ({
        id: entry.id,
        organizationId: entry.organizationId,
        actorUserId: entry.actorUserId,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        ipAddress: entry.ipAddress,
        createdAt: entry.createdAt.toISOString(),
      }));
    });
  }

  async switchOrganization(
    auth: AuthContext,
    targetOrganizationId: string,
  ): Promise<SwitchOrganizationResult> {
    const membership = await this.prisma.runInTenantTransaction(
      targetOrganizationId,
      (tx) =>
        tx.organizationMembership.findUnique({
          where: {
            organizationId_userId: {
              organizationId: targetOrganizationId,
              userId: auth.userId,
            },
          },
          include: {
            organization: true,
            role: true,
          },
        }),
    );

    if (
      !membership ||
      membership.status !== MembershipStatus.ACTIVE ||
      membership.organization.status === OrganizationStatus.SUSPENDED
    ) {
      throw new ForbiddenException('You do not have active access to that organization.');
    }

    const switched = await this.prisma.switchUserSessionOrganization(
      auth.sessionId,
      auth.userId,
      targetOrganizationId,
    );
    if (!switched) {
      throw new ForbiddenException('Session could not be switched to that organization.');
    }

    await this.auditService.record({
      organizationId: targetOrganizationId,
      actorUserId: auth.userId,
      action: 'ORGANIZATION_SWITCHED',
      resourceType: 'Organization',
      resourceId: targetOrganizationId,
      metadata: { previousOrganizationId: auth.organizationId },
    });

    const role = membership.role.code as unknown as Role;
    const accessToken = await this.authService.signAccessToken({
      sub: auth.userId,
      sid: auth.sessionId,
      orgId: targetOrganizationId,
      email: auth.email,
      isSuperAdmin: auth.isPlatformSuperAdmin,
      tokenType: 'access',
    });

    return {
      accessToken,
      expiresInSeconds: getSecurityConfig().jwtAccessTtlSeconds,
      activeOrganization: {
        id: membership.organization.id,
        name: membership.organization.name,
        slug: membership.organization.slug,
        timezone: membership.organization.timezone,
        currency: membership.organization.currency,
        distanceUnit: membership.organization.distanceUnit,
      },
      role,
    };
  }
}
