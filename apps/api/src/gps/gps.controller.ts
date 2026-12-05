import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  type RawBodyRequest,
} from '@nestjs/common';
import type { Request } from 'express';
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
  constructor(@Inject(GpsService) private readonly gpsService: GpsService) {}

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
  @ApiOperation({ summary: 'Receive raw-body HMAC-SHA256 authenticated GPS provider webhook telemetry' })
  async ingestWebhook(
    @Param('configId', ParseUUIDPipe) configId: string,
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-fleetos-signature') fleetosSignature: string | undefined,
    @Headers('x-fleetos-timestamp') fleetosTimestamp: string | undefined,
    @Headers('x-fleetos-nonce') fleetosNonce: string | undefined,
    @Headers('x-webhook-signature') webhookSignature: string | undefined,
    @Headers('x-webhook-timestamp') webhookTimestamp: string | undefined,
    @Headers('x-webhook-id') webhookId: string | undefined,
  ): Promise<IngestOutcome> {
    if (!Buffer.isBuffer(req.rawBody) || req.rawBody.byteLength === 0) {
      throw new BadRequestException('Raw HTTP request body is required for webhook signature verification.');
    }

    return this.gpsService.ingestWebhook({
      integrationConfigId: configId,
      rawBody: req.rawBody,
      headers: {
        fleetosSignature,
        fleetosTimestamp,
        fleetosNonce,
        webhookSignature,
        webhookTimestamp,
        webhookId,
      },
      ipAddress: req.ip ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    });
  }
}
