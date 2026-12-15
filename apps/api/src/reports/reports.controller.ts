import { Controller, Get, Header, Param, ParseEnumPipe, ParseUUIDPipe, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext, PermissionCode, ReportResponse, ReportType } from '@fleetos/shared-types';
import type { Response } from 'express';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { ReportsService } from './reports.service';

@ApiTags('Reports & Analytics')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(private readonly reportsService: ReportsService) {}

  @Get(':type')
  @RequirePermissions(PermissionCode.REPORTS_READ)
  @ApiOperation({ summary: 'Generate authorized tenant report data' })
  async getReport(
    @CurrentAuth() auth: AuthContext,
    @Param('type', new ParseEnumPipe(ReportType)) type: ReportType,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('vehicleId', new ParseUUIDPipe({ optional: true })) vehicleId?: string,
  ): Promise<ReportResponse> {
    return this.reportsService.generateReport(auth, type, { from, to, vehicleId });
  }

  @Get(':type/export.csv')
  @RequirePermissions(PermissionCode.REPORTS_EXPORT)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @ApiOperation({ summary: 'Export authorized tenant report as formula-safe CSV' })
  async exportCsv(
    @CurrentAuth() auth: AuthContext,
    @Param('type', new ParseEnumPipe(ReportType)) type: ReportType,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('vehicleId', new ParseUUIDPipe({ optional: true })) vehicleId: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    res.setHeader('Content-Disposition', `attachment; filename="fleetos-${type.toLowerCase()}.csv"`);
    return this.reportsService.exportCsv(auth, type, { from, to, vehicleId });
  }
}
