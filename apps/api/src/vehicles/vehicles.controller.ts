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
  PermissionCode,
  VehicleStatus,
  VehicleView,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { AssignDriverDto, CreateVehicleDto, UpdateVehicleDto } from './dto/vehicle.dto';
import { VehiclesService } from './vehicles.service';

@ApiTags('Vehicles')
@ApiBearerAuth()
@Controller('vehicles')
export class VehiclesController {
  constructor(private readonly vehiclesService: VehiclesService) {}

  @Get()
  @RequirePermissions(PermissionCode.VEHICLES_READ)
  @ApiOperation({ summary: 'List tenant vehicles' })
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query('status') status?: VehicleStatus,
  ): Promise<VehicleView[]> {
    return this.vehiclesService.list(auth, status);
  }

  @Get(':id')
  @RequirePermissions(PermissionCode.VEHICLES_READ)
  @ApiOperation({ summary: 'Get vehicle profile' })
  async getById(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<VehicleView> {
    return this.vehiclesService.getById(auth, id);
  }

  @Post()
  @RequirePermissions(PermissionCode.VEHICLES_WRITE)
  @ApiOperation({ summary: 'Create vehicle within tenant subscription quota' })
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateVehicleDto,
  ): Promise<VehicleView> {
    return this.vehiclesService.create(auth, dto);
  }

  @Patch(':id')
  @RequirePermissions(PermissionCode.VEHICLES_WRITE)
  @ApiOperation({ summary: 'Update vehicle details or status' })
  async update(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateVehicleDto,
  ): Promise<VehicleView> {
    return this.vehiclesService.update(auth, id, dto);
  }

  @Delete(':id')
  @RequirePermissions(PermissionCode.VEHICLES_WRITE)
  @ApiOperation({ summary: 'Archive vehicle safely preserving history' })
  async archive(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ archived: boolean }> {
    return this.vehiclesService.archive(auth, id);
  }

  @Post(':id/assign-driver')
  @RequirePermissions(PermissionCode.VEHICLES_WRITE)
  @ApiOperation({ summary: 'Assign driver to vehicle' })
  async assignDriver(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignDriverDto,
  ): Promise<{ assigned: boolean; vehicleId: string; driverId: string }> {
    return this.vehiclesService.assignDriver(auth, id, dto);
  }
}
