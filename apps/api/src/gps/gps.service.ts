import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  GpsIntegrationMode as PrismaGpsIntegrationMode,
  HardwareOwnershipMode as PrismaHardwareOwnershipMode,
  VehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  DeviceConnectionStatus,
  GpsDeviceView,
  GpsIntegrationMode,
  GpsProviderCatalogView,
  HardwareOwnershipMode,
  IntegrationConfigView,
  LiveVehicleTrackingView,
  NormalizedTelemetry,
  TelemetryDataSource,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { EncryptionService } from '../common/crypto/encryption.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { PrismaService } from '../prisma/prisma.service';
import { GpsAdapterRegistry } from './adapters/gps-provider-adapter.interface';
import {
  CreateIntegrationConfigDto,
  PairGpsDeviceDto,
  RegisterGpsDeviceDto,
  SimulatorTickDto,
} from './dto/gps.dto';
import { IngestOutcome, TelemetryProcessorService } from './telemetry-processor.service';
import { computeDeviceConnectionStatus } from './telemetry-validator';

@Injectable()
export class GpsService {
  private readonly adapterRegistry = new GpsAdapterRegistry();

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryptionService: EncryptionService,
    private readonly entitlementService: EntitlementService,
    private readonly auditService: AuditService,
    private readonly telemetryProcessor: TelemetryProcessorService,
  ) {}

  async listProviders(): Promise<GpsProviderCatalogView[]> {
    const rows = await this.prisma.gpsProvider.findMany({
      where: { isActive: true },
      orderBy: { code: 'asc' },
    });
    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      integrationMode: r.integrationMode as unknown as GpsIntegrationMode,
      requiresApproval: r.requiresApproval,
      isActive: r.isActive,
    }));
  }

  async listIntegrations(auth: AuthContext): Promise<IntegrationConfigView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.integrationConfig.findMany({
        where: { organizationId: auth.organizationId },
        include: { provider: true },
        orderBy: { createdAt: 'desc' },
      });

      // Never return decrypted credentials or webhookSecretHash.
      return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        providerCode: row.provider.code,
        providerName: row.provider.name,
        name: row.name,
        ownershipMode: row.ownershipMode as unknown as HardwareOwnershipMode,
        status: row.status,
        lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
        createdAt: row.createdAt.toISOString(),
      }));
    });
  }

  async createIntegration(
    auth: AuthContext,
    dto: CreateIntegrationConfigDto,
  ): Promise<IntegrationConfigView> {
    const providerCode = dto.providerCode.trim().toUpperCase();
    const adapter = this.adapterRegistry.get(providerCode);
    adapter.validateCredentials(dto.credentials);

    const provider = await this.prisma.gpsProvider.findUnique({
      where: { code: providerCode },
    });
    if (!provider || !provider.isActive) {
      throw new NotFoundException(`GPS provider ${providerCode} is not available.`);
    }

    const webhookSecret =
      typeof dto.credentials['webhookSecret'] === 'string'
        ? dto.credentials['webhookSecret']
        : null;
    const webhookSecretHash = webhookSecret
      ? this.encryptionService.hashOpaqueToken(webhookSecret)
      : null;

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const created = await tx.integrationConfig.create({
        data: {
          organizationId: auth.organizationId,
          providerId: provider.id,
          name: dto.name.trim(),
          ownershipMode: dto.ownershipMode as unknown as PrismaHardwareOwnershipMode,
          credentialsEncrypted: this.encryptionService.encryptSecret(
            JSON.stringify(dto.credentials),
            `${auth.organizationId}:${providerCode}`,
          ),
          webhookSecretHash,
        },
        include: { provider: true },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'GPS_INTEGRATION_CONFIGURED',
          resourceType: 'IntegrationConfig',
          resourceId: created.id,
          metadata: { providerCode, ownershipMode: dto.ownershipMode },
        },
        tx,
      );

      return {
        id: created.id,
        organizationId: created.organizationId,
        providerCode: created.provider.code,
        providerName: created.provider.name,
        name: created.name,
        ownershipMode: created.ownershipMode as unknown as HardwareOwnershipMode,
        status: created.status,
        lastSyncedAt: created.lastSyncedAt?.toISOString() ?? null,
        createdAt: created.createdAt.toISOString(),
      };
    });
  }

  async listDevices(auth: AuthContext): Promise<GpsDeviceView[]> {
    const now = new Date();
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.gpsDevice.findMany({
        where: { organizationId: auth.organizationId },
        orderBy: { createdAt: 'desc' },
      });

      return rows.map((row) => ({
        id: row.id,
        organizationId: row.organizationId,
        integrationConfigId: row.integrationConfigId,
        vehicleId: row.vehicleId,
        deviceIdentifier: row.deviceIdentifier,
        imeiOrSerial: row.imeiOrSerial,
        hardwareModel: row.hardwareModel,
        connectionStatus: computeDeviceConnectionStatus(row.lastTelemetryAt, now),
        lastTelemetryAt: row.lastTelemetryAt?.toISOString() ?? null,
        isSimulated: row.isSimulated,
      }));
    });
  }

  async registerDevice(auth: AuthContext, dto: RegisterGpsDeviceDto): Promise<GpsDeviceView> {
    const normalizedIdentifier = dto.deviceIdentifier.trim();

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      await this.entitlementService.assertGpsDeviceQuota(auth.organizationId, tx);

      const integration = await tx.integrationConfig.findFirst({
        where: { id: dto.integrationConfigId, organizationId: auth.organizationId },
        include: { provider: true },
      });
      if (!integration) {
        throw new NotFoundException('Integration configuration not found.');
      }

      if (dto.vehicleId) {
        const vehicle = await tx.vehicle.findFirst({
          where: { id: dto.vehicleId, organizationId: auth.organizationId, archivedAt: null },
          select: { id: true },
        });
        if (!vehicle) throw new NotFoundException('Vehicle not found in organization.');
      }

      const existing = await tx.gpsDevice.findUnique({
        where: {
          organizationId_deviceIdentifier: {
            organizationId: auth.organizationId,
            deviceIdentifier: normalizedIdentifier,
          },
        },
        select: { id: true },
      });
      if (existing) {
        throw new ConflictException(`GPS device ${normalizedIdentifier} is already registered.`);
      }

      const isSimulated =
        integration.provider.integrationMode === PrismaGpsIntegrationMode.SIMULATOR;

      const created = await tx.gpsDevice.create({
        data: {
          organizationId: auth.organizationId,
          integrationConfigId: integration.id,
          vehicleId: dto.vehicleId ?? null,
          deviceIdentifier: normalizedIdentifier,
          imeiOrSerial: dto.imeiOrSerial?.trim() ?? null,
          hardwareModel: dto.hardwareModel?.trim() ?? null,
          isSimulated,
        },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'GPS_DEVICE_REGISTERED',
          resourceType: 'GpsDevice',
          resourceId: created.id,
          metadata: { deviceIdentifier: normalizedIdentifier, isSimulated },
        },
        tx,
      );

      return {
        id: created.id,
        organizationId: created.organizationId,
        integrationConfigId: created.integrationConfigId,
        vehicleId: created.vehicleId,
        deviceIdentifier: created.deviceIdentifier,
        imeiOrSerial: created.imeiOrSerial,
        hardwareModel: created.hardwareModel,
        connectionStatus: DeviceConnectionStatus.UNCONFIGURED,
        lastTelemetryAt: null,
        isSimulated: created.isSimulated,
      };
    });
  }

  async pairDevice(
    auth: AuthContext,
    deviceId: string,
    dto: PairGpsDeviceDto,
  ): Promise<GpsDeviceView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const [device, vehicle] = await Promise.all([
        tx.gpsDevice.findFirst({
          where: { id: deviceId, organizationId: auth.organizationId },
        }),
        tx.vehicle.findFirst({
          where: { id: dto.vehicleId, organizationId: auth.organizationId, archivedAt: null },
        }),
      ]);

      if (!device) throw new NotFoundException('GPS device not found.');
      if (!vehicle) throw new NotFoundException('Vehicle not found.');

      const updated = await tx.gpsDevice.update({
        where: { id: device.id },
        data: { vehicleId: vehicle.id },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'GPS_DEVICE_PAIRED',
          resourceType: 'GpsDevice',
          resourceId: device.id,
          metadata: { vehicleId: vehicle.id },
        },
        tx,
      );

      return {
        id: updated.id,
        organizationId: updated.organizationId,
        integrationConfigId: updated.integrationConfigId,
        vehicleId: updated.vehicleId,
        deviceIdentifier: updated.deviceIdentifier,
        imeiOrSerial: updated.imeiOrSerial,
        hardwareModel: updated.hardwareModel,
        connectionStatus: computeDeviceConnectionStatus(updated.lastTelemetryAt),
        lastTelemetryAt: updated.lastTelemetryAt?.toISOString() ?? null,
        isSimulated: updated.isSimulated,
      };
    });
  }

  async getLiveTracking(auth: AuthContext): Promise<LiveVehicleTrackingView[]> {
    const now = new Date();
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const vehicles = await tx.vehicle.findMany({
        where: {
          organizationId: auth.organizationId,
          status: { not: VehicleStatus.ARCHIVED },
        },
        include: {
          location: {
            include: { device: { select: { deviceIdentifier: true } } },
          },
        },
        orderBy: { name: 'asc' },
      });

      return vehicles.map((v) => {
        if (!v.location) {
          return {
            vehicleId: v.id,
            registrationNumber: v.registrationNumber,
            vehicleName: v.name,
            telemetry: null,
            lastUpdatedAt: null,
            connectionStatus: DeviceConnectionStatus.UNCONFIGURED,
            isSimulated: false,
            dataSource: null,
          };
        }

        const connectionStatus = computeDeviceConnectionStatus(v.location.recordedAt, now);
        return {
          vehicleId: v.id,
          registrationNumber: v.registrationNumber,
          vehicleName: v.name,
          lastUpdatedAt: v.location.recordedAt.toISOString(),
          connectionStatus,
          isSimulated: v.location.isSimulated,
          dataSource: v.location.dataSource as unknown as TelemetryDataSource,
          telemetry: {
            vehicleId: v.id,
            deviceId: v.location.deviceId,
            deviceIdentifier: v.location.device.deviceIdentifier,
            latitude: v.location.latitude,
            longitude: v.location.longitude,
            speedKmh: v.location.speedKmh,
            heading: v.location.heading,
            ignitionOn: v.location.ignitionOn,
            odometerKm: v.location.odometerKm,
            accuracyMeters: v.location.accuracyMeters,
            recordedAt: v.location.recordedAt.toISOString(),
            dataSource: v.location.dataSource as unknown as TelemetryDataSource,
            isSimulated: v.location.isSimulated,
            connectionStatus,
          },
        };
      });
    });
  }

  async getVehicleHistory(
    auth: AuthContext,
    vehicleId: string,
    limit = 200,
  ): Promise<NormalizedTelemetry[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 1000);
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.telemetryEvent.findMany({
        where: { organizationId: auth.organizationId, vehicleId },
        include: { device: { select: { deviceIdentifier: true } } },
        orderBy: { recordedAt: 'desc' },
        take: safeLimit,
      });

      return rows.map((r) => ({
        vehicleId: r.vehicleId,
        deviceId: r.deviceId,
        deviceIdentifier: r.device.deviceIdentifier,
        latitude: r.latitude,
        longitude: r.longitude,
        speedKmh: r.speedKmh,
        heading: r.heading,
        ignitionOn: r.ignitionOn,
        odometerKm: r.odometerKm,
        accuracyMeters: r.accuracyMeters,
        recordedAt: r.recordedAt.toISOString(),
        dataSource: r.dataSource as unknown as TelemetryDataSource,
        isSimulated: r.isSimulated,
        connectionStatus: r.connectionStatus as unknown as DeviceConnectionStatus,
      }));
    });
  }

  async ingestSimulatorTick(auth: AuthContext, dto: SimulatorTickDto): Promise<IngestOutcome> {
    if (process.env.NODE_ENV === 'production' && process.env.ENABLE_GPS_SIMULATOR !== 'true') {
      throw new ForbiddenException('GPS simulator is disabled in production environments.');
    }

    const device = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      return tx.gpsDevice.findFirst({
        where: { id: dto.deviceId, organizationId: auth.organizationId },
        include: { integrationConfig: { include: { provider: true } } },
      });
    });

    if (!device) {
      throw new NotFoundException('GPS device not found.');
    }

    if (device.integrationConfig.provider.integrationMode !== PrismaGpsIntegrationMode.SIMULATOR) {
      throw new BadRequestException(
        'Simulator ticks can only be submitted to devices bound to a SIMULATOR integration.',
      );
    }

    const adapter = this.adapterRegistry.get('SIMULATOR');
    const readings = adapter.normalizePayload({
      deviceIdentifier: device.deviceIdentifier,
      latitude: dto.latitude,
      longitude: dto.longitude,
      speedKmh: dto.speedKmh ?? 0,
      heading: dto.heading ?? null,
      ignitionOn: dto.ignitionOn ?? null,
      odometerKm: dto.odometerKm ?? null,
      recordedAt: new Date().toISOString(),
    });

    return this.telemetryProcessor.processReadings(
      auth.organizationId,
      device.integrationConfigId,
      readings,
    );
  }

  async ingestWebhook(
    integrationConfigId: string,
    signatureHeader: string | undefined,
    rawBody: string,
    parsedBody: unknown,
  ): Promise<IngestOutcome> {
    const integration = await this.prisma.runInSystemAuthTransaction(
      'WEBHOOK_RESOLVE',
      (tx) =>
        tx.integrationConfig.findUnique({
          where: { id: integrationConfigId },
          include: { provider: true },
        }),
    );

    if (!integration || integration.status !== 'ACTIVE') {
      throw new NotFoundException('Integration configuration not found or inactive.');
    }

    const decrypted = JSON.parse(
      this.encryptionService.decryptSecret(
        integration.credentialsEncrypted,
        `${integration.organizationId}:${integration.provider.code}`,
      ),
    ) as Record<string, unknown>;

    const secret = decrypted['webhookSecret'];
    if (typeof secret !== 'string' || !signatureHeader) {
      throw new UnauthorizedException('Missing webhook signature verification.');
    }

    const expectedSig = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
    const providedSig = signatureHeader.replace(/^sha256=/i, '').trim();

    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    const providedBuf = Buffer.from(providedSig, 'utf8');
    if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
      throw new UnauthorizedException('Invalid webhook HMAC signature.');
    }

    const adapter = this.adapterRegistry.get(integration.provider.code);
    const readings = adapter.normalizePayload(parsedBody);
    return this.telemetryProcessor.processReadings(
      integration.organizationId,
      integration.id,
      readings,
    );
  }
}
