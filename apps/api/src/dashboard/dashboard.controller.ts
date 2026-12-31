import { Controller, Get, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthContext,
  DashboardSummaryView,
  PermissionCode,
  UnassignedInboxView,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { DashboardService } from './dashboard.service';
import { InboxQueryDto } from './dto/dashboard.dto';
import { OperationsInboxService } from './operations-inbox.service';

@ApiTags('Dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(
    private readonly dashboardService: DashboardService,
    private readonly inboxService: OperationsInboxService,
  ) {}

  @Get('summary')
  @RequirePermissions(PermissionCode.ORG_READ)
  @ApiOperation({ summary: 'Get authorized adaptive database-backed fleet dashboard summary' })
  async getSummary(@CurrentAuth() auth: AuthContext): Promise<DashboardSummaryView> {
    return this.dashboardService.getSummary(auth);
  }

  @Get('inbox')
  @RequirePermissions(PermissionCode.ORG_READ)
  @ApiOperation({
    summary:
      'List unassigned vehicles, drivers, trips, GPS devices & incomplete records with server-side pagination, filtering & sorting',
  })
  async getUnassignedInbox(
    @CurrentAuth() auth: AuthContext,
    @Query() query: InboxQueryDto,
  ): Promise<UnassignedInboxView> {
    return this.inboxService.getInbox(auth, query);
  }
}
