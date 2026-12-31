import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthContext,
  ImportEntitySpec,
  ImportJobView,
  PermissionCode,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { ExecuteImportDto, PreviewImportDto } from './dto/import.dto';
import { ImportsService } from './imports.service';

@ApiTags('Customer Data Imports')
@ApiBearerAuth()
@Controller('imports')
export class ImportsController {
  constructor(private readonly importsService: ImportsService) {}

  @Get('specs')
  @RequirePermissions(PermissionCode.ORG_READ)
  @ApiOperation({ summary: 'List supported CSV/Excel import schemas, field aliases, and headers' })
  getSpecs(): readonly ImportEntitySpec[] {
    return this.importsService.getSpecs();
  }

  @Get()
  @RequirePermissions(PermissionCode.ORG_READ)
  @ApiOperation({ summary: 'List tenant data import history and audit summaries' })
  async listJobs(@CurrentAuth() auth: AuthContext): Promise<ImportJobView[]> {
    return this.importsService.listJobs(auth);
  }

  @Get(':id')
  @RequirePermissions(PermissionCode.ORG_READ)
  @ApiOperation({ summary: 'Inspect a single tenant data import job, error report, or preview' })
  async getJob(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ImportJobView> {
    return this.importsService.getJob(auth, id);
  }

  @Get(':id/errors.csv')
  @RequirePermissions(PermissionCode.ORG_READ)
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @ApiOperation({ summary: 'Download formula-safe CSV validation error report for a tenant import job' })
  async downloadErrorCsv(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ): Promise<string> {
    const report = await this.importsService.getErrorReportCsv(auth, id);
    res.setHeader('Content-Disposition', `attachment; filename="${report.filename}"`);
    return report.csv;
  }

  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Parse, map, validate, and preview CSV/Excel rows without mutating operational tables' })
  async previewImport(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: PreviewImportDto,
  ): Promise<ImportJobView> {
    return this.importsService.previewImport(auth, dto);
  }

  @Post(':id/execute')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Atomically commit a validated preview import job inside a tenant RLS transaction' })
  async executeImport(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ExecuteImportDto,
  ): Promise<ImportJobView> {
    return this.importsService.executeImport(auth, id, dto);
  }

  @Post(':id/rollback')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Safely roll back a completed import batch if no operational history references it' })
  async rollbackImport(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<ImportJobView> {
    return this.importsService.rollbackImport(auth, id);
  }
}
