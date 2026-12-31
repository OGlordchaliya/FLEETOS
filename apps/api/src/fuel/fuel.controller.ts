import { Body, Controller, Get, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthContext,
  FuelRecordView,
  FuelSummaryView,
  PermissionCode,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { CreateFuelRecordDto } from './dto/fuel.dto';
import { FuelService } from './fuel.service';

@ApiTags('Fuel Management')
@ApiBearerAuth()
@Controller('fuel')
export class FuelController {
  constructor(private readonly fuelService: FuelService) {}

  @Get()
  @RequirePermissions(PermissionCode.FUEL_READ)
  @ApiOperation({ summary: 'List fuel entries with source and estimation flags' })
  async list(
    @CurrentAuth() auth: AuthContext,
    @Query('vehicleId', new ParseUUIDPipe({ optional: true })) vehicleId?: string,
  ): Promise<FuelRecordView[]> {
    return this.fuelService.list(auth, vehicleId);
  }

  @Post()
  @RequirePermissions(PermissionCode.FUEL_WRITE)
  @ApiOperation({ summary: 'Create fuel entry' })
  async create(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateFuelRecordDto,
  ): Promise<FuelRecordView> {
    return this.fuelService.create(auth, dto);
  }

  @Get('summary')
  @RequirePermissions(PermissionCode.FUEL_READ)
  @ApiOperation({ summary: 'Compute fuel consumption, efficiency, and cost per km' })
  async summary(
    @CurrentAuth() auth: AuthContext,
    @Query('vehicleId', new ParseUUIDPipe({ optional: true })) vehicleId?: string,
  ): Promise<FuelSummaryView> {
    return this.fuelService.getSummary(auth, vehicleId);
  }
}
