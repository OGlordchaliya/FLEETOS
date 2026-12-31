import { Controller, Get, HttpCode, HttpStatus, Param, ParseEnumPipe, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AlertStatus, AlertView, AuthContext, PermissionCode } from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { AlertsService } from './alerts.service';

@ApiTags('Alerts')
@ApiBearerAuth()
@Controller('alerts')
export class AlertsController {
  constructor(private readonly alertsService: AlertsService) {}

  @Get()
  @RequirePermissions(PermissionCode.ALERTS_READ)
  @ApiOperation({ summary: 'List tenant alerts' })
  async listAlerts(
    @CurrentAuth() auth: AuthContext,
    @Query('status', new ParseEnumPipe(AlertStatus, { optional: true })) status?: AlertStatus,
  ): Promise<AlertView[]> {
    return this.alertsService.listAlerts(auth, status);
  }

  @Post(':id/resolve')
  @HttpCode(HttpStatus.OK)
  @RequirePermissions(PermissionCode.ALERTS_MANAGE)
  @ApiOperation({ summary: 'Resolve alert' })
  async resolveAlert(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<AlertView> {
    return this.alertsService.resolveAlert(auth, id);
  }
}
