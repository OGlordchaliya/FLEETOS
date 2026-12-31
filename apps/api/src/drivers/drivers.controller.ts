import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext, DriverView, PermissionCode, VehicleAssignmentHistoryView } from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { CreateDriverDto, UpdateDriverDto } from './dto/driver.dto';
import { DriversService } from './drivers.service';

@ApiTags('Drivers')
@ApiBearerAuth()
@Controller('drivers')
export class DriversController {
  constructor(private readonly driversService: DriversService) {}

  @Get()
  @RequirePermissions(PermissionCode.DRIVERS_READ)
  @ApiOperation({ summary: 'List drivers (PII automatically masked without drivers:pii:read)' })
  async list(@CurrentAuth() auth: AuthContext): Promise<DriverView[]> {
    return this.driversService.list(auth);
  }

  @Get(':id')
  @RequirePermissions(PermissionCode.DRIVERS_READ)
  @ApiOperation({ summary: 'Get driver profile (PII protected by RBAC)' })
  async getById(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<DriverView> {
    return this.driversService.getById(auth, id);
  }

  @Get(':id/assignments')
  @RequirePermissions(PermissionCode.DRIVERS_READ)
  @ApiOperation({ summary: 'List driver vehicle assignment history' })
  async listAssignments(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<Array<VehicleAssignmentHistoryView & { vehicleRegistration?: string }>> {
    return this.driversService.listAssignments(auth, id);
  }

  @Post()
  @RequirePermissions(PermissionCode.DRIVERS_WRITE)
  @ApiOperation({ summary: 'Create driver profile' })
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateDriverDto,
  ): Promise<DriverView> {
    return this.driversService.create(auth, dto);
  }

  @Patch(':id')
  @RequirePermissions(PermissionCode.DRIVERS_WRITE)
  @ApiOperation({ summary: 'Update driver profile' })
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateDriverDto,
  ): Promise<DriverView> {
    return this.driversService.update(auth, id, dto);
  }

  @Delete(':id')
  @RequirePermissions(PermissionCode.DRIVERS_WRITE)
  @ApiOperation({ summary: 'Archive driver profile' })
  async archive(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ archived: boolean }> {
    return this.driversService.archive(auth, id);
  }
}
