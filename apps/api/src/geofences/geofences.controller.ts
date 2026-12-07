import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthContext,
  GeofenceEventView,
  GeofenceView,
  PermissionCode,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import {
  AssignGeofenceVehiclesDto,
  CreateGeofenceDto,
  UpdateGeofenceDto,
} from './dto/geofence.dto';
import { GeofencesService } from './geofences.service';

@ApiTags('Geofencing')
@ApiBearerAuth()
@Controller('geofences')
export class GeofencesController {
  constructor(private readonly geofencesService: GeofencesService) {}

  @Get()
  @RequirePermissions(PermissionCode.GEOFENCES_READ)
  @ApiOperation({ summary: 'List organization geofences' })
  async list(@CurrentAuth() auth: AuthContext): Promise<GeofenceView[]> {
    return this.geofencesService.list(auth);
  }

  @Post()
  @RequirePermissions(PermissionCode.GEOFENCES_WRITE)
  @ApiOperation({ summary: 'Create circular or polygonal geofence' })
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateGeofenceDto,
  ): Promise<GeofenceView> {
    return this.geofencesService.create(auth, dto);
  }

  @Patch(':id')
  @RequirePermissions(PermissionCode.GEOFENCES_WRITE)
  @ApiOperation({ summary: 'Edit geofence metadata or spatial boundary' })
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateGeofenceDto,
  ): Promise<GeofenceView> {
    return this.geofencesService.update(auth, id, dto);
  }

  @Post(':id/vehicles')
  @RequirePermissions(PermissionCode.GEOFENCES_WRITE)
  @ApiOperation({ summary: 'Assign vehicles to a geofence' })
  async assignVehicles(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignGeofenceVehiclesDto,
  ): Promise<{ assignedCount: number }> {
    return this.geofencesService.assignVehicles(auth, id, dto);
  }

  @Get('events')
  @RequirePermissions(PermissionCode.GEOFENCES_READ)
  @ApiOperation({ summary: 'List geofence entry/exit history' })
  async listEvents(
    @CurrentAuth() auth: AuthContext,
    @Query('limit') limit?: string,
  ): Promise<GeofenceEventView[]> {
    const parsed = limit ? Number.parseInt(limit, 10) : 50;
    return this.geofencesService.listEvents(auth, Number.isNaN(parsed) ? 50 : parsed);
  }

  @Delete(':id')
  @RequirePermissions(PermissionCode.GEOFENCES_WRITE)
  @ApiOperation({ summary: 'Delete geofence' })
  async remove(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ deleted: boolean }> {
    return this.geofencesService.remove(auth, id);
  }
}
