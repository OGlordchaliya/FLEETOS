import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthContext,
  PermissionCode,
  RouteView,
  TripStatus,
  TripView,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { CreateRouteDto, CreateTripDto, UpdateTripStatusDto } from './dto/trip.dto';
import { TripsService } from './trips.service';

@ApiTags('Trips & Routes')
@ApiBearerAuth()
@Controller()
export class TripsController {
  constructor(private readonly tripsService: TripsService) {}

  @Get('routes')
  @RequirePermissions(PermissionCode.TRIPS_READ)
  @ApiOperation({ summary: 'List route templates for organization' })
  async listRoutes(@CurrentAuth() auth: AuthContext): Promise<RouteView[]> {
    return this.tripsService.listRoutes(auth);
  }

  @Post('routes')
  @RequirePermissions(PermissionCode.TRIPS_WRITE)
  @ApiOperation({ summary: 'Create route template' })
  async createRoute(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateRouteDto,
  ): Promise<RouteView> {
    return this.tripsService.createRoute(auth, dto);
  }

  @Get('trips')
  @RequirePermissions(PermissionCode.TRIPS_READ)
  @ApiOperation({ summary: 'List organization trips' })
  async listTrips(
    @CurrentAuth() auth: AuthContext,
    @Query('status') status?: TripStatus,
  ): Promise<TripView[]> {
    return this.tripsService.listTrips(auth, status);
  }

  @Post('trips')
  @RequirePermissions(PermissionCode.TRIPS_WRITE)
  @ApiOperation({ summary: 'Create and assign a trip' })
  async createTrip(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateTripDto,
  ): Promise<TripView> {
    return this.tripsService.createTrip(auth, dto);
  }

  @Patch('trips/:id/status')
  @RequirePermissions(PermissionCode.TRIPS_WRITE)
  @ApiOperation({ summary: 'Transition trip status with backend state-machine validation' })
  async updateStatus(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTripStatusDto,
  ): Promise<TripView> {
    return this.tripsService.updateStatus(auth, id, dto);
  }
}
