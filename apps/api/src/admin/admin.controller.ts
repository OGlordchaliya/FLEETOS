import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthContext } from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequireSuperAdmin, SuperAdminGuard } from '../security/guards/super-admin.guard';

@ApiTags('Platform Super Admin')
@ApiBearerAuth()
@Controller('admin')
@UseGuards(SuperAdminGuard)
export class AdminController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  @Get('organizations')
  @RequireSuperAdmin()
  @ApiOperation({ summary: 'Audited Platform Super Admin organization metadata directory (zero PII/secrets)' })
  async listOrganizations(@CurrentAuth() auth: AuthContext) {
    const organizations = await this.prisma.getAuthClient().organization.findMany({
      orderBy: { createdAt: 'desc' },
      take: 100,
      select: {
        id: true,
        name: true,
        slug: true,
        status: true,
        timezone: true,
        createdAt: true,
      },
    });

    await this.auditService.record({
      organizationId: null,
      actorUserId: auth.userId,
      action: 'SUPER_ADMIN_TENANT_LIST',
      resourceType: 'Organization',
      resourceId: null,
      metadata: { returnedCount: organizations.length },
    });

    return organizations.map((o) => ({
      ...o,
      createdAt: o.createdAt.toISOString(),
    }));
  }
}
