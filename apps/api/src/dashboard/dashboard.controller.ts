import { Controller, Get } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext, DashboardSummaryView, PermissionCode } from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { DashboardService } from './dashboard.service';

@ApiTags('Dashboard')
@ApiBearerAuth()
@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboardService: DashboardService) {}

  @Get('summary')
  @RequirePermissions(PermissionCode.ORG_READ)
  @ApiOperation({ summary: 'Get authorized database-backed fleet dashboard summary' })
  async getSummary(@CurrentAuth() auth: AuthContext): Promise<DashboardSummaryView> {
    return this.dashboardService.getSummary(auth);
  }
}
