import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import {
  AuthContext,
  GpsDeviceView,
  GpsProviderCatalogView,
  IntegrationConfigView,
  LiveVehicleTrackingView,
  NormalizedTelemetry,
  PermissionCode,
} from '@fleetos/shared-types';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { Public } from '../security/decorators/public.decorator';
import {
  CreateIntegrationConfigDto,
  PairGpsDeviceDto,
  RegisterGpsDeviceDto,
  SimulatorTickDto,
} from './dto/gps.dto';
import { GpsService } from './gps.service';
import type { IngestOutcome } from './telemetry-processor.service';

@ApiTags('GPS & Live Telemetry')
@Controller('gps')
export class GpsController {
  constructor(private readonly gpsService: GpsService) {}

  @Get('providers')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_READ)
  @ApiOperation({ summary: 'List supported GPS provider adapters' })
  async listProviders(): Promise<GpsProviderCatalogView[]> {
    return this.gpsService.listProviders();
  }

  @Get('integrations')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_READ)
  @ApiOperation({ summary: 'List organization GPS integrations (credentials never exposed)' })
  async listIntegrations(@CurrentAuth() auth: AuthContext): Promise<IntegrationConfigView[]> {
    return this.gpsService.listIntegrations(auth);
  }

  @Post('integrations')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'Configure encrypted GPS provider integration' })
  async createIntegration(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: CreateIntegrationConfigDto,
  ): Promise<IntegrationConfigView> {
    return this.gpsService.createIntegration(auth, dto);
  }

  @Get('devices')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_READ)
  @ApiOperation({ summary: 'List registered GPS hardware/simulator devices' })
  async listDevices(@CurrentAuth() auth: AuthContext): Promise<GpsDeviceView[]> {
    return this.gpsService.listDevices(auth);
  }

  @Post('devices')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'Register GPS device within subscription device quota' })
  async registerDevice(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: RegisterGpsDeviceDto,
  ): Promise<GpsDeviceView> {
    return this.gpsService.registerDevice(auth, dto);
  }

  @Post('devices/:id/pair')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'Pair GPS device with an organization vehicle' })
  async pairDevice(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PairGpsDeviceDto,
  ): Promise<GpsDeviceView> {
    return this.gpsService.pairDevice(auth, id, dto);
  }

  @Get('live')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.TELEMETRY_READ)
  @ApiOperation({ summary: 'Get latest vehicle positions with ONLINE/STALE/OFFLINE & simulation status' })
  async getLiveTracking(@CurrentAuth() auth: AuthContext): Promise<LiveVehicleTrackingView[]> {
    return this.gpsService.getLiveTracking(auth);
  }

  @Get('vehicles/:vehicleId/history')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.TELEMETRY_READ)
  @ApiOperation({ summary: 'Get vehicle telemetry history' })
  async getVehicleHistory(
    @CurrentAuth() auth: AuthContext,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Query('limit') limit?: string,
  ): Promise<NormalizedTelemetry[]> {
    const parsed = limit ? Number.parseInt(limit, 10) : 200;
    return this.gpsService.getVehicleHistory(auth, vehicleId, Number.isNaN(parsed) ? 200 : parsed);
  }

  @Post('simulator/tick')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'Inject simulated GPS telemetry (development/testing only)' })
  async ingestSimulatorTick(
    @CurrentAuth() auth: AuthContext,
    @Body() dto: SimulatorTickDto,
  ): Promise<IngestOutcome> {
    return this.gpsService.ingestSimulatorTick(auth, dto);
  }

  @Public()
  @Post('webhooks/:configId')
  @HttpCode(HttpStatus.OK)
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @ApiOperation({ summary: 'Receive HMAC-SHA256 authenticated GPS provider webhook telemetry' })
  async ingestWebhook(
    @Param('configId', ParseUUIDPipe) configId: string,
    @Headers('x-fleetos-signature') signature: string | undefined,
    @Body() body: unknown,
  ): Promise<IngestOutcome> {
    return this.gpsService.ingestWebhook(configId, signature, JSON.stringify(body), body);
  }
}
