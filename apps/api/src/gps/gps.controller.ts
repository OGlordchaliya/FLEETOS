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
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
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
  DeadLetterStatus,
  GeofenceSpatialVehiclesView,
  GpsDeviceSyncResultView,
  GpsDeviceView,
  GpsProviderCatalogView,
  GpsProviderSyncResultView,
  IntegrationConfigView,
  type IntegrationVerificationResult,
  LiveVehicleTrackingView,
  NormalizedTelemetry,
  PermissionCode,
  SpatialNearbyVehicleView,
  TelemetryDeadLetterView,
  VehicleRoutePlaybackResponse,
} from '@fleetos/shared-types';
import type { QueueStatusSnapshot } from '../queues/telemetry-queue.service';
import { CurrentAuth } from '../security/decorators/current-auth.decorator';
import { RequirePermissions } from '../security/decorators/permissions.decorator';
import { Public } from '../security/decorators/public.decorator';
import {
  CreateIntegrationConfigDto,
  NearbySpatialQueryDto,
  PairGpsDeviceDto,
  RegisterGpsDeviceDto,
  SimulatorTickDto,
  UpdateIntegrationCredentialsDto,
  VehiclePlaybackQueryDto,
  ViewportSpatialQueryDto,
} from './dto/gps.dto';
import { GpsService } from './gps.service';
import { SpatialQueryService } from './spatial-query.service';
import type { IngestOutcome } from './telemetry-processor.service';

@ApiTags('GPS & Live Telemetry')
@Controller('gps')
export class GpsController {
  constructor(
    @Inject(GpsService) private readonly gpsService: GpsService,
    @Inject(SpatialQueryService) private readonly spatialQueryService: SpatialQueryService,
  ) {}

  @Get('providers')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_READ)
  @ApiOperation({ summary: 'List supported GPS provider adapters' })
  async listProviders(): Promise<GpsProviderCatalogView[]> {
    return this.gpsService.listProviders();
  }

  @Get('protocols')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_READ)
  @ApiOperation({ summary: 'List GPS protocol decoders and explicit hardware-blocked descriptors' })
  listProtocols() {
    return this.gpsService.listProtocols();
  }

  @Get('queues/status')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_READ)
  @ApiOperation({ summary: 'Inspect telemetry queue status (global job counts restricted to platform super admins)' })
  async getQueueStatus(@CurrentAuth() auth: AuthContext): Promise<QueueStatusSnapshot> {
    return this.gpsService.getQueueStatus(auth);
  }

  @Get('dead-letters')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_READ)
  @ApiOperation({ summary: 'List tenant-scoped failed telemetry dead-letter events' })
  async listDeadLetters(
    @CurrentAuth() auth: AuthContext,
    @Query('status', new ParseEnumPipe(DeadLetterStatus, { optional: true })) status?: DeadLetterStatus,
  ): Promise<TelemetryDeadLetterView[]> {
    return this.gpsService.listDeadLetters(auth, status);
  }

  @Post('dead-letters/:id/replay')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'Replay one pending tenant telemetry dead-letter batch' })
  async replayDeadLetter(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<{ deadLetterId: string; status: DeadLetterStatus; jobId?: string; outcome?: IngestOutcome }> {
    return this.gpsService.replayDeadLetter(auth, id);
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

  @Patch('integrations/:id/credentials')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'Rotate or update encrypted credentials for an existing GPS integration' })
  async updateIntegrationCredentials(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateIntegrationCredentialsDto,
  ): Promise<IntegrationConfigView> {
    return this.gpsService.updateIntegrationCredentials(auth, id, dto);
  }

  @Post('integrations/:id/verify')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'Verify stored GPS integration configuration and live connection state' })
  async verifyIntegration(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<IntegrationVerificationResult> {
    return this.gpsService.verifyIntegration(auth, id);
  }

  @Post('integrations/:id/sync-devices')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'Sync remote OEM vehicles/devices into tenant-scoped GPS device records' })
  async syncIntegrationDevices(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<GpsDeviceSyncResultView> {
    return this.gpsService.syncIntegrationDevices(auth, id);
  }

  @Post('integrations/:id/sync')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'Execute incremental cursor-based OEM telemetry sync (Samsara/Geotab)' })
  async syncIntegrationTelemetry(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<GpsProviderSyncResultView> {
    return this.gpsService.syncIntegrationTelemetry(auth, id);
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
  @ApiOperation({ summary: 'Pair GPS device with an organization vehicle and optionally reconcile unassigned history' })
  async pairDevice(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: PairGpsDeviceDto,
  ): Promise<GpsDeviceView> {
    return this.gpsService.pairDevice(auth, id, dto);
  }

  @Post('devices/:id/unpair')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.INTEGRATIONS_MANAGE)
  @ApiOperation({ summary: 'Unpair GPS device from vehicle while preserving historical telemetry' })
  async unpairDevice(
    @CurrentAuth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<GpsDeviceView> {
    return this.gpsService.unpairDevice(auth, id);
  }

  @Get('devices/:deviceId/history')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.TELEMETRY_READ)
  @ApiOperation({ summary: 'Inspect bounded historical telemetry for any registered GPS device (paired or unassigned)' })
  async getDeviceHistory(
    @CurrentAuth() auth: AuthContext,
    @Param('deviceId', ParseUUIDPipe) deviceId: string,
    @Query() query: VehiclePlaybackQueryDto,
  ): Promise<Array<Omit<NormalizedTelemetry, 'vehicleId'> & { vehicleId: string | null }>> {
    return this.gpsService.getDeviceHistory(auth, deviceId, {
      limit: query.limit,
      from: query.from,
      to: query.to,
      order: query.order,
    });
  }

  @Get('live')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.TELEMETRY_READ)
  @ApiOperation({ summary: 'Get latest vehicle positions with ONLINE/STALE/OFFLINE & simulation status' })
  async getLiveTracking(@CurrentAuth() auth: AuthContext): Promise<LiveVehicleTrackingView[]> {
    return this.gpsService.getLiveTracking(auth);
  }

  @Get('spatial/viewport')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.TELEMETRY_READ)
  @ApiOperation({ summary: 'PostGIS spatial query: active vehicle locations inside WGS84 map viewport' })
  async getVehiclesInViewport(
    @CurrentAuth() auth: AuthContext,
    @Query() query: ViewportSpatialQueryDto,
  ): Promise<LiveVehicleTrackingView[]> {
    return this.spatialQueryService.findVehiclesInViewport(auth, query);
  }

  @Get('spatial/nearby')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.TELEMETRY_READ)
  @ApiOperation({ summary: 'PostGIS geodesic query: vehicles within radiusMeters of point' })
  async getVehiclesNearby(
    @CurrentAuth() auth: AuthContext,
    @Query() query: NearbySpatialQueryDto,
  ): Promise<SpatialNearbyVehicleView[]> {
    return this.spatialQueryService.findVehiclesNearby(auth, query);
  }

  @Get('spatial/geofences/:geofenceId/vehicles')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.TELEMETRY_READ)
  @ApiOperation({ summary: 'PostGIS spatial classification of vehicles inside/outside a geofence' })
  async getVehiclesByGeofence(
    @CurrentAuth() auth: AuthContext,
    @Param('geofenceId', ParseUUIDPipe) geofenceId: string,
  ): Promise<GeofenceSpatialVehiclesView> {
    return this.spatialQueryService.findVehiclesByGeofence(auth, geofenceId);
  }

  @Get('vehicles/:vehicleId/history')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.TELEMETRY_READ)
  @ApiOperation({ summary: 'Get bounded vehicle telemetry history' })
  async getVehicleHistory(
    @CurrentAuth() auth: AuthContext,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Query() query: VehiclePlaybackQueryDto,
  ): Promise<NormalizedTelemetry[]> {
    return this.gpsService.getVehicleHistory(auth, vehicleId, {
      limit: query.limit,
      from: query.from,
      to: query.to,
      order: query.order,
    });
  }

  @Get('vehicles/:vehicleId/playback')
  @ApiBearerAuth()
  @RequirePermissions(PermissionCode.TELEMETRY_READ)
  @ApiOperation({ summary: 'Get chronological paginated route playback points and PostGIS geodesic route distance' })
  async getVehiclePlayback(
    @CurrentAuth() auth: AuthContext,
    @Param('vehicleId', ParseUUIDPipe) vehicleId: string,
    @Query() query: VehiclePlaybackQueryDto,
  ): Promise<VehicleRoutePlaybackResponse> {
    return this.spatialQueryService.getVehiclePlayback(auth, vehicleId, query);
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
    @Headers('x-samsara-signature') samsaraSignature: string | undefined,
    @Headers('x-samsara-timestamp') samsaraTimestamp: string | undefined,
    @Headers('x-samsara-event-id') samsaraEventId: string | undefined,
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
        samsaraSignature,
        samsaraTimestamp,
        samsaraEventId,
      },
      ipAddress: req.ip ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    });
  }
}
