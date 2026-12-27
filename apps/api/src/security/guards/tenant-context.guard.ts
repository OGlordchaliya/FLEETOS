import {
  BadRequestException,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { MembershipStatus, OrganizationStatus } from '@prisma/client';
import {
  getPermissionsForRole,
  PermissionCode,
  Role,
} from '@fleetos/shared-types';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import type { AuthenticatedExpressRequest } from '../types/authenticated-request.type';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

@Injectable()
export class TenantContextGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedExpressRequest>();
    const claims = request.jwtClaims;
    if (!claims) {
      throw new UnauthorizedException('Missing verified identity claims');
    }

    const requestedOrgHeader = request.headers['x-organization-id'];
    const headerOrgId =
      typeof requestedOrgHeader === 'string' && requestedOrgHeader.trim().length > 0
        ? requestedOrgHeader.trim()
        : null;

    if (headerOrgId && !UUID_REGEX.test(headerOrgId)) {
      throw new BadRequestException({
        code: 'INVALID_ORGANIZATION_ID',
        message: 'Invalid x-organization-id header format.',
      });
    }

    const safeAuditPath = (request.url ?? '').split(/[?#]/)[0] || '/';

    if (headerOrgId && headerOrgId !== claims.orgId && !claims.isSuperAdmin) {
      await this.auditService.record({
        organizationId: claims.orgId,
        actorUserId: claims.sub,
        action: 'TENANT_ISOLATION_VIOLATION_ATTEMPT',
        resourceType: 'Organization',
        resourceId: headerOrgId,
        metadata: { sessionOrgId: claims.orgId, attemptedOrgId: headerOrgId, path: safeAuditPath },
        ipAddress: request.ip ?? null,
        userAgent: request.headers['user-agent'] ?? null,
      });

      throw new ForbiddenException({
        code: 'TENANT_ISOLATION_VIOLATION',
        message: 'Cross-tenant access denied.',
      });
    }

    const targetOrganizationId = headerOrgId ?? claims.orgId;
    if (!UUID_REGEX.test(targetOrganizationId)) {
      throw new UnauthorizedException('Malformed organization claim in access token.');
    }

    if (claims.isSuperAdmin && headerOrgId && headerOrgId !== claims.orgId) {
      await this.auditService.record({
        organizationId: claims.orgId,
        actorUserId: claims.sub,
        action: 'SUPER_ADMIN_TENANT_ACCESS',
        resourceType: 'Organization',
        resourceId: targetOrganizationId,
        metadata: { sessionOrgId: claims.orgId, targetOrganizationId, path: safeAuditPath },
        ipAddress: request.ip ?? null,
        userAgent: request.headers['user-agent'] ?? null,
      });
    }

    const membership = await this.prisma.runInTenantTransaction(
      targetOrganizationId,
      (tx) =>
        tx.organizationMembership.findUnique({
          where: {
            organizationId_userId: {
              organizationId: targetOrganizationId,
              userId: claims.sub,
            },
          },
          select: {
            status: true,
            organization: {
              select: {
                id: true,
                status: true,
              },
            },
            role: {
              select: {
                code: true,
                isSystem: true,
                permissions: {
                  select: {
                    permission: {
                      select: { code: true },
                    },
                  },
                },
              },
            },
          },
        }),
    );

    if (
      !membership ||
      membership.status !== MembershipStatus.ACTIVE ||
      membership.organization.status === OrganizationStatus.SUSPENDED
    ) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Active organization membership is required for this tenant.',
      });
    }

    const role = membership.role.code as unknown as Role;
    const dbPermissions = membership.role.permissions.map(
      (rp) => rp.permission.code as PermissionCode,
    );
    const permissions =
      dbPermissions.length > 0
        ? dbPermissions
        : membership.role.isSystem === false
          ? []
          : getPermissionsForRole(role);

    request.auth = {
      userId: claims.sub,
      sessionId: claims.sid,
      organizationId: targetOrganizationId,
      email: claims.email,
      role,
      permissions,
      isPlatformSuperAdmin: claims.isSuperAdmin,
    };

    return true;
  }
}
