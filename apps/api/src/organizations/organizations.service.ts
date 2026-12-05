import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { MembershipStatus, OrganizationStatus } from '@prisma/client';
import {
  AuditLogSummary,
  AuthContext,
  OrganizationSummary,
  Role,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { getSecurityConfig } from '../common/config/security.config';
import { PrismaService } from '../prisma/prisma.service';

export interface OrganizationMemberView {
  membershipId: string;
  userId: string;
  email: string;
  fullName: string;
  role: Role;
  status: string;
  joinedAt: string;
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
    const membership = await this.prisma.organizationMembership.findUnique({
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
    });

    if (
      !membership ||
      membership.status !== MembershipStatus.ACTIVE ||
      membership.organization.status === OrganizationStatus.SUSPENDED
    ) {
      throw new ForbiddenException('You do not have active access to that organization.');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.userSession.update({
        where: { id: auth.sessionId },
        data: { activeOrganizationId: targetOrganizationId },
      });

      await this.auditService.record(
        {
          organizationId: targetOrganizationId,
          actorUserId: auth.userId,
          action: 'ORGANIZATION_SWITCHED',
          resourceType: 'Organization',
          resourceId: targetOrganizationId,
          metadata: { previousOrganizationId: auth.organizationId },
        },
        tx,
      );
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
