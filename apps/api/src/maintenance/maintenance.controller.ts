import { Body, Controller, Get, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthContext,
  MaintenanceRecordView,
  PermissionCode,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import {
  CreateMaintenanceRecordDto,
  CreateMaintenanceScheduleDto,
} from './dto/maintenance.dto';
import { MaintenanceScheduleView, MaintenanceService } from './maintenance.service';

@ApiTags('Maintenance')
@ApiBearerAuth()
@Controller('maintenance')
export class MaintenanceController {
  constructor(private readonly maintenanceService: MaintenanceService) {}

  @Get('schedules')
  @RequirePermissions(PermissionCode.MAINTENANCE_READ)
  @ApiOperation({ summary: 'List maintenance schedules and due reminders' })
  async listSchedules(
    @CurrentAuth() auth: AuthContext,
    @Query('vehicleId', new ParseUUIDPipe({ optional: true })) vehicleId?: string,
  ): Promise<MaintenanceScheduleView[]> {
    return this.maintenanceService.listSchedules(auth, vehicleId);
  }

  @Post('schedules')
  @RequirePermissions(PermissionCode.MAINTENANCE_WRITE)
  @ApiOperation({ summary: 'Create preventive maintenance schedule' })
  async createSchedule(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateMaintenanceScheduleDto,
  ): Promise<MaintenanceScheduleView> {
    return this.maintenanceService.createSchedule(auth, dto);
  }

  @Get('records')
  @RequirePermissions(PermissionCode.MAINTENANCE_READ)
  @ApiOperation({ summary: 'List maintenance and repair records' })
  async listRecords(
    @CurrentAuth() auth: AuthContext,
    @Query('vehicleId', new ParseUUIDPipe({ optional: true })) vehicleId?: string,
  ): Promise<MaintenanceRecordView[]> {
    return this.maintenanceService.listRecords(auth, vehicleId);
  }

  @Post('records')
  @RequirePermissions(PermissionCode.MAINTENANCE_WRITE)
  @ApiOperation({ summary: 'Log maintenance service or repair record' })
  async createRecord(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateMaintenanceRecordDto,
  ): Promise<MaintenanceRecordView> {
    return this.maintenanceService.createRecord(auth, dto);
  }
}
