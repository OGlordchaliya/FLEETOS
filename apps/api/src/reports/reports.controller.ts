import {
  BadRequestException,
  Controller,
  Get,
  Header,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthContext,
  PermissionCode,
  type ReportExportJobView,
  ReportResponse,
  ReportType,
} from '@fleetos/shared-types';
import type { Response } from 'express';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { ReportExportJobsService } from './report-export-jobs.service';
import { ReportsService } from './reports.service';

@ApiTags('Reports & Analytics')
@ApiBearerAuth()
@Controller('reports')
export class ReportsController {
  constructor(
    private readonly reportsService: ReportsService,
    private readonly exportJobsService: ReportExportJobsService,
  ) {}

  @Get('jobs/:jobId')
  @RequirePermissions(PermissionCode.REPORTS_EXPORT)
  @ApiOperation({ summary: 'Inspect status of a tenant-scoped async report export job' })
  async getExportJob(
    @CurrentAuth() auth: AuthContext,
    @Param('jobId', ParseUUIDPipe) jobId: string,
  ): Promise<ReportExportJobView> {
    return this.exportJobsService.getJob(auth, jobId);
  }

  @Post('jobs/:jobId/cancel')
  @RequirePermissions(PermissionCode.REPORTS_EXPORT)
  @ApiOperation({ summary: 'Cancel an uncompleted async report export job' })
  async cancelExportJob(
    @CurrentAuth() auth: AuthContext,
    @Param('jobId', ParseUUIDPipe) jobId: string,
  ): Promise<ReportExportJobView> {
    return this.exportJobsService.cancelJob(auth, jobId);
  }

  @Get('jobs/:jobId/download')
  @RequirePermissions(PermissionCode.REPORTS_EXPORT)
  @ApiOperation({ summary: 'Get short-lived pre-signed download URL for a completed export job artifact' })
  async getExportJobDownload(
    @CurrentAuth() auth: AuthContext,
    @Param('jobId', ParseUUIDPipe) jobId: string,
  ): Promise<{ url: string; expiresAt: string; format: string }> {
    return this.exportJobsService.getDownloadUrl(auth, jobId);
  }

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

  @Get(':type/stream.csv')
  @RequirePermissions(PermissionCode.REPORTS_EXPORT)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @ApiOperation({ summary: 'Stream authorized tenant report incrementally as formula-safe CSV' })
  async streamCsv(
    @CurrentAuth() auth: AuthContext,
    @Param('type', new ParseEnumPipe(ReportType)) type: ReportType,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('vehicleId', new ParseUUIDPipe({ optional: true })) vehicleId: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    res.setHeader('Content-Disposition', `attachment; filename="fleetos-${type.toLowerCase()}.csv"`);
    const stream = await this.reportsService.streamCsv(auth, type, { from, to, vehicleId });
    return new StreamableFile(stream);
  }

  @Get(':type/export.pdf')
  @RequirePermissions(PermissionCode.REPORTS_EXPORT)
  @Header('Content-Type', 'application/pdf')
  @ApiOperation({ summary: 'Export authorized tenant report as structured multi-page PDF 1.4' })
  async exportPdf(
    @CurrentAuth() auth: AuthContext,
    @Param('type', new ParseEnumPipe(ReportType)) type: ReportType,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('vehicleId', new ParseUUIDPipe({ optional: true })) vehicleId: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ): Promise<StreamableFile> {
    res.setHeader('Content-Disposition', `attachment; filename="fleetos-${type.toLowerCase()}.pdf"`);
    const pdf = await this.reportsService.exportPdf(auth, type, { from, to, vehicleId });
    return new StreamableFile(pdf);
  }

  @Post(':type/jobs')
  @RequirePermissions(PermissionCode.REPORTS_EXPORT)
  @ApiOperation({ summary: 'Create a tracked report export job (CSV or PDF)' })
  async createExportJob(
    @CurrentAuth() auth: AuthContext,
    @Param('type', new ParseEnumPipe(ReportType)) type: ReportType,
    @Query('format') format: string | undefined,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @Query('vehicleId', new ParseUUIDPipe({ optional: true })) vehicleId: string | undefined,
  ): Promise<ReportExportJobView> {
    const rawFormat = (format ?? 'CSV').trim().toUpperCase();
    if (rawFormat !== 'CSV' && rawFormat !== 'PDF') {
      throw new BadRequestException('Export format must be CSV or PDF.');
    }
    return this.exportJobsService.createJob(auth, type, rawFormat, { from, to, vehicleId });
  }
}
