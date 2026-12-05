import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MembershipStatus, OrganizationStatus, RoleCode } from '@prisma/client';
import {
  AuditLogSummary,
  AuthContext,
  OrganizationSummary,
  Role,
  SubscriptionEntitlementsView,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { getSecurityConfig } from '../common/config/security.config';
import { EncryptionService } from '../common/crypto/encryption.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateInvitationDto } from './dto/organization.dto';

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
}

export interface SwitchOrganizationResult {
  accessToken: string;
  expiresInSeconds: number;
  activeOrganization: OrganizationSummary;
  role: Role;
}

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly authService: AuthService,
    private readonly auditService: AuditService,
    private readonly entitlementService: EntitlementService,
    private readonly encryptionService: EncryptionService,
  ) {}

  async getCurrentOrganization(auth: AuthContext): Promise<OrganizationSummary> {
    const org = await this.prisma.organization.findUnique({
      where: { id: auth.organizationId },
    });
    if (!org) {
      throw new NotFoundException('Organization not found.');
    }

    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      timezone: org.timezone,
      currency: org.currency,
      distanceUnit: org.distanceUnit,
    };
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

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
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
      const role = await tx.role.upsert({
        where: { code: roleCode },
        update: {},
        create: {
          code: roleCode,
          name: dto.role,
          description: `System role ${dto.role}`,
          isSystem: true,
        },
      });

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
    const invitation = await this.prisma.runInSystemAuthTransaction(
      'INVITE_ACCEPT',
      (tx) =>
        tx.organizationInvitation.findUnique({
          where: { tokenHash },
          include: { role: true },
        }),
    );

    if (!invitation || invitation.acceptedAt !== null || invitation.expiresAt <= new Date()) {
      throw new BadRequestException('Invalid or expired organization invitation.');
    }

    if (invitation.email !== auth.email.toLowerCase()) {
      throw new ForbiddenException('Invitation email does not match the signed-in account.');
    }

    await this.prisma.runInTenantTransaction(invitation.organizationId, async (tx) => {
      await tx.organizationInvitation.update({
        where: { id: invitation.id },
        data: { acceptedAt: new Date() },
      });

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

    await this.prisma.runInSystemAuthTransaction('ORG_SWITCH', async (tx) => {
      await tx.userSession.update({
        where: { id: auth.sessionId },
        data: { activeOrganizationId: targetOrganizationId },
      });
    });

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
