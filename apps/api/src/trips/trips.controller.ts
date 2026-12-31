import { Body, Controller, Get, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  AuthContext,
  PermissionCode,
  RouteView,
  TripEventView,
  TripStatus,
  TripView,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequireAnyPermissions, RequirePermissions } from '../security/decorators/permissions.decorator';
import { AssignTripDto, CreateRouteDto, CreateTripDto, UpdateTripStatusDto } from './dto/trip.dto';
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
  @ApiOperation({ summary: 'List organization trips (scoped to own assigned trips for DRIVER role)' })
  async listTrips(
    @CurrentAuth() auth: AuthContext,
    @Query('status', new ParseEnumPipe(TripStatus, { optional: true })) status?: TripStatus,
  ): Promise<TripView[]> {
    return this.tripsService.listTrips(auth, status);
  }

  @Post('trips')
  @RequirePermissions(PermissionCode.TRIPS_WRITE)
  @ApiOperation({ summary: 'Plan or assign a trip (vehicle and driver may be attached progressively)' })
  async createTrip(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateTripDto,
  ): Promise<TripView> {
    return this.tripsService.createTrip(auth, dto);
  }

  @Patch('trips/:id/assign')
  @RequirePermissions(PermissionCode.TRIPS_WRITE)
  @ApiOperation({ summary: 'Assign or reassign vehicle and/or driver on a trip with audit/event history' })
  async assignTrip(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AssignTripDto,
  ): Promise<TripView> {
    return this.tripsService.assignTrip(auth, id, dto);
  }

  @Get('trips/:id/events')
  @RequirePermissions(PermissionCode.TRIPS_READ)
  @ApiOperation({ summary: 'List chronological trip assignment and lifecycle events' })
  async getTripEvents(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<TripEventView[]> {
    return this.tripsService.getTripEvents(auth, id);
  }

  @Patch('trips/:id/status')
  @RequireAnyPermissions(PermissionCode.TRIPS_WRITE, PermissionCode.TRIPS_SELF_UPDATE)
  @ApiOperation({ summary: 'Transition trip status with backend state-machine & driver-self-update validation' })
  async updateStatus(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateTripStatusDto,
  ): Promise<TripView> {
    return this.tripsService.updateStatus(auth, id, dto);
  }
}
