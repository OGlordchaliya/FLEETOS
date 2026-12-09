import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  PayloadTooLargeException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  DeadLetterStatus as PrismaDeadLetterStatus,
  GpsIntegrationMode as PrismaGpsIntegrationMode,
  HardwareOwnershipMode as PrismaHardwareOwnershipMode,
  VehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  DeadLetterStatus,
  DeviceConnectionStatus,
  GpsDeviceView,
  GpsIntegrationMode,
  GpsProviderCatalogView,
  HardwareOwnershipMode,
  IngestProtocol,
  IntegrationConfigView,
  LiveVehicleTrackingView,
  NormalizedTelemetry,
  TelemetryDataSource,
  TelemetryDeadLetterView,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { EncryptionService } from '../common/crypto/encryption.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  computeTenantDeadLetterSummary,
  TelemetryQueueService,
  type QueueStatusSnapshot,
} from '../queues/telemetry-queue.service';
import {
  GpsAdapterRegistry,
  WEBHOOK_REPLAY_WINDOW_MS,
  type RawTelemetryReading,
  type WebhookRequestHeaders,
} from './adapters/gps-provider-adapter.interface';

export const MAX_WEBHOOK_PAYLOAD_BYTES = 262_144; // 256 KB

export interface WebhookIngestRequest {
  integrationConfigId: string;
  rawBody: Buffer;
  headers: WebhookRequestHeaders;
  ipAddress?: string | null;
  userAgent?: string | null;
  now?: Date;
}
import {
  CreateIntegrationConfigDto,
  PairGpsDeviceDto,
  RegisterGpsDeviceDto,
  SimulatorTickDto,
} from './dto/gps.dto';
import { IngestOutcome, TelemetryProcessorService } from './telemetry-processor.service';
import {
  computeDeviceConnectionStatus,
  normalizeSensorsRecord,
} from './telemetry-validator';

@Injectable()
export class GpsService {
  private readonly adapterRegistry = new GpsAdapterRegistry();

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryptionService: EncryptionService,
    private readonly entitlementService: EntitlementService,
    private readonly auditService: AuditService,
    private readonly telemetryProcessor: TelemetryProcessorService,
    @Optional() private readonly telemetryQueueService?: TelemetryQueueService,
  ) {}

  async listProviders(): Promise<GpsProviderCatalogView[]> {
    const rows = await this.prisma.gpsProvider.findMany({
      where: { isActive: true },
      orderBy: { code: 'asc' },
    });
    return rows.map((r) => {
      const adapter = this.adapterRegistry.find(r.code);
      return {
        id: r.id,
        code: r.code,
        name: r.name,
        integrationMode: r.integrationMode as unknown as GpsIntegrationMode,
        requiresApproval: r.requiresApproval,
        isActive: r.isActive,
        ...(adapter
          ? {
              supportedProtocols: [...adapter.supportedProtocols],
              hardwareVerificationStatus: adapter.hardwareVerificationStatus,
            }
          : { hardwareVerificationStatus: 'PENDING_HARDWARE_SPEC' as const }),
      };
    });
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
          archivedAt: null,
          status: { not: VehicleStatus.ARCHIVED },
        },
        include: {
          location: {
            include: { device: { select: { deviceIdentifier: true } } },
          },
          assignments: {
            where: { isActive: true, driver: { archivedAt: null } },
            orderBy: { assignedAt: 'desc' },
            take: 1,
            include: { driver: { select: { fullName: true } } },
          },
          trips: {
            where: { status: { in: ['ASSIGNED', 'IN_PROGRESS', 'DELAYED'] } },
            orderBy: { plannedDeparture: 'desc' },
            take: 1,
            select: { id: true, status: true, origin: true, destination: true },
          },
        },
        orderBy: { name: 'asc' },
      });

      return vehicles.map((v) => {
        const assignedDriverName = v.assignments[0]?.driver.fullName ?? null;
        const activeTripRow = v.trips[0] ?? null;
        const activeTrip = activeTripRow
          ? {
              id: activeTripRow.id,
              status: activeTripRow.status,
              origin: activeTripRow.origin,
              destination: activeTripRow.destination,
            }
          : null;

        if (!v.location) {
          return {
            vehicleId: v.id,
            registrationNumber: v.registrationNumber,
            vehicleName: v.name,
            vehicleType: v.vehicleType,
            assignedDriverName,
            activeTrip,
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
          vehicleType: v.vehicleType,
          assignedDriverName,
          activeTrip,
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
            ...(v.location.fuelLevelPct !== null ? { fuelLevelPct: v.location.fuelLevelPct } : {}),
            ...(normalizeSensorsRecord(v.location.sensorsJson)
              ? { sensors: normalizeSensorsRecord(v.location.sensorsJson) }
              : {}),
            ...(v.location.ingestProtocol
              ? { ingestProtocol: v.location.ingestProtocol as IngestProtocol }
              : {}),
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
    optionsOrLimit:
      | number
      | { limit?: number; from?: string; to?: string; order?: 'asc' | 'desc' } = 200,
  ): Promise<NormalizedTelemetry[]> {
    const opts =
      typeof optionsOrLimit === 'number'
        ? { limit: optionsOrLimit }
        : optionsOrLimit;
    const safeLimit = Math.min(Math.max(opts.limit ?? 200, 1), 1000);
    const fromDate = opts.from ? new Date(opts.from) : undefined;
    const toDate = opts.to ? new Date(opts.to) : undefined;
    if (fromDate && Number.isNaN(fromDate.getTime())) {
      throw new BadRequestException('Invalid "from" ISO timestamp.');
    }
    if (toDate && Number.isNaN(toDate.getTime())) {
      throw new BadRequestException('Invalid "to" ISO timestamp.');
    }
    if (fromDate && toDate && fromDate > toDate) {
      throw new BadRequestException('"from" timestamp must not exceed "to" timestamp.');
    }

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.telemetryEvent.findMany({
        where: {
          organizationId: auth.organizationId,
          vehicleId,
          ...(fromDate || toDate
            ? {
                recordedAt: {
                  ...(fromDate ? { gte: fromDate } : {}),
                  ...(toDate ? { lte: toDate } : {}),
                },
              }
            : {}),
        },
        include: { device: { select: { deviceIdentifier: true } } },
        orderBy: { recordedAt: opts.order === 'asc' ? 'asc' : 'desc' },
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
        ...(r.fuelLevelPct !== null ? { fuelLevelPct: r.fuelLevelPct } : {}),
        ...(normalizeSensorsRecord(r.sensorsJson)
          ? { sensors: normalizeSensorsRecord(r.sensorsJson) }
          : {}),
        ...(r.ingestProtocol ? { ingestProtocol: r.ingestProtocol as IngestProtocol } : {}),
        recordedAt: r.recordedAt.toISOString(),
        receivedAt: r.receivedAt.toISOString(),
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

  async ingestWebhook(request: WebhookIngestRequest): Promise<IngestOutcome> {
    if (!Buffer.isBuffer(request.rawBody) || request.rawBody.byteLength === 0) {
      throw new BadRequestException('Non-empty raw HTTP body bytes are required.');
    }

    if (request.rawBody.byteLength > MAX_WEBHOOK_PAYLOAD_BYTES) {
      throw new PayloadTooLargeException(
        `Webhook payload exceeds ${MAX_WEBHOOK_PAYLOAD_BYTES} byte limit.`,
      );
    }

    const integration = await this.prisma.resolveActiveWebhookIntegration(
      request.integrationConfigId,
    );

    if (!integration || integration.status !== 'ACTIVE') {
      throw new NotFoundException('Integration configuration not found or inactive.');
    }

    const adapter = this.adapterRegistry.get(integration.provider.code);
    if (
      !adapter.supportsWebhook ||
      typeof adapter.verifyWebhookRequest !== 'function' ||
      integration.provider.integrationMode === PrismaGpsIntegrationMode.SIMULATOR
    ) {
      throw new ForbiddenException('Integration provider does not support inbound webhooks.');
    }

    const decrypted = JSON.parse(
      this.encryptionService.decryptSecret(
        integration.credentialsEncrypted,
        `${integration.organizationId}:${integration.provider.code}`,
      ),
    ) as Record<string, unknown>;

    const secret = decrypted['webhookSecret'];
    if (typeof secret !== 'string' || secret.trim().length < 16) {
      await this.auditService.record({
        organizationId: integration.organizationId,
        actorUserId: null,
        action: 'GPS_WEBHOOK_AUTH_FAILED',
        resourceType: 'IntegrationConfig',
        resourceId: integration.id,
        metadata: {
          providerCode: integration.provider.code,
          reason: 'missing_configured_webhook_secret',
        },
        ipAddress: request.ipAddress ?? null,
        userAgent: request.userAgent ?? null,
      });
      throw new UnauthorizedException('Webhook signature verification is not configured.');
    }

    const now = request.now ?? new Date();
    let verified: { requestTimestamp: Date; replayKey: string };
    try {
      verified = adapter.verifyWebhookRequest({
        rawBody: request.rawBody,
        secret,
        headers: request.headers,
        now,
      });
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Signature verification failed';
      await this.auditService.record({
        organizationId: integration.organizationId,
        actorUserId: null,
        action: 'GPS_WEBHOOK_AUTH_FAILED',
        resourceType: 'IntegrationConfig',
        resourceId: integration.id,
        metadata: {
          providerCode: integration.provider.code,
          reason,
        },
        ipAddress: request.ipAddress ?? null,
        userAgent: request.userAgent ?? null,
      });
      throw error;
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(request.rawBody.toString('utf8'));
    } catch {
      throw new BadRequestException('Malformed JSON webhook payload.');
    }

    // Validate normalized telemetry payload before recording replay receipt so malformed requests do not poison receipts.
    const readings = adapter.normalizePayload(parsedBody);

    const useAsyncQueue = Boolean(this.telemetryQueueService?.isAsyncIngestionEnabled());
    const expiresAt = new Date(now.getTime() + WEBHOOK_REPLAY_WINDOW_MS);
    let outcome: IngestOutcome;
    try {
      outcome = await this.prisma.runInTenantTransaction(
        integration.organizationId,
        async (tx) => {
          const receipt = await tx.webhookReceipt.create({
            data: {
              organizationId: integration.organizationId,
              integrationConfigId: integration.id,
              replayKey: verified.replayKey,
              requestTimestamp: verified.requestTimestamp,
              expiresAt,
            },
            select: { id: true },
          });

          if (useAsyncQueue && this.telemetryQueueService) {
            // Enqueue prior to COMMIT so queue failure rolls back the replay receipt safely.
            const { jobId } = await this.telemetryQueueService.enqueueTelemetryBatch({
              organizationId: integration.organizationId,
              integrationConfigId: integration.id,
              ingestProtocol: IngestProtocol.WEBHOOK,
              readings,
              queuedAt: now.toISOString(),
              webhookReceiptId: receipt.id,
            });
            return {
              accepted: 0,
              duplicates: 0,
              rejected: 0,
              queued: readings.length,
              jobId,
              telemetry: [],
            };
          }

          return this.telemetryProcessor.processReadingsInTransaction(
            tx,
            integration.organizationId,
            integration.id,
            readings,
          );
        },
      );
    } catch (error) {
      const prismaCode = (error as { code?: string } | null)?.code;
      if (prismaCode === 'P2002') {
        await this.auditService.record({
          organizationId: integration.organizationId,
          actorUserId: null,
          action: 'GPS_WEBHOOK_REPLAY_DETECTED',
          resourceType: 'IntegrationConfig',
          resourceId: integration.id,
          metadata: {
            providerCode: integration.provider.code,
            requestTimestamp: verified.requestTimestamp.toISOString(),
          },
          ipAddress: request.ipAddress ?? null,
          userAgent: request.userAgent ?? null,
        });
        throw new UnauthorizedException('Replayed webhook request rejected.');
      }
      throw error;
    }

    if (!useAsyncQueue) {
      await this.telemetryProcessor.emitPostCommitEffects(integration.organizationId, outcome);
    }

    await this.auditService.record({
      organizationId: integration.organizationId,
      actorUserId: null,
      action: useAsyncQueue ? 'GPS_WEBHOOK_QUEUED' : 'GPS_WEBHOOK_INGESTED',
      resourceType: 'IntegrationConfig',
      resourceId: integration.id,
      metadata: {
        providerCode: integration.provider.code,
        accepted: outcome.accepted,
        duplicates: outcome.duplicates,
        rejected: outcome.rejected,
        ...(outcome.queued !== undefined ? { queued: outcome.queued, jobId: outcome.jobId } : {}),
      },
      ipAddress: request.ipAddress ?? null,
      userAgent: request.userAgent ?? null,
    });

    return outcome;
  }

  async listDeadLetters(
    auth: AuthContext,
    status?: DeadLetterStatus,
  ): Promise<TelemetryDeadLetterView[]> {
    if (!this.telemetryQueueService) {
      return [];
    }
    return this.telemetryQueueService.listDeadLetters(auth, status);
  }

  async replayDeadLetter(
    auth: AuthContext,
    deadLetterId: string,
  ): Promise<{ deadLetterId: string; status: DeadLetterStatus; jobId?: string; outcome?: IngestOutcome }> {
    const useAsyncQueue = Boolean(this.telemetryQueueService?.isAsyncIngestionEnabled());
    let inlineOutcome: IngestOutcome | undefined;

    const result = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      // Atomically claim PENDING -> REQUEUED under PostgreSQL row lock before external BullMQ enqueue
      // so concurrent requests block and fail cleanly; any subsequent failure rolls claim back to PENDING.
      const claim = await tx.telemetryDeadLetter.updateMany({
        where: {
          id: deadLetterId,
          organizationId: auth.organizationId,
          status: PrismaDeadLetterStatus.PENDING,
        },
        data: {
          status: PrismaDeadLetterStatus.REQUEUED,
          requeuedAt: new Date(),
          resolvedById: auth.userId,
        },
      });

      if (claim.count === 0) {
        const existing = await tx.telemetryDeadLetter.findFirst({
          where: { id: deadLetterId, organizationId: auth.organizationId },
          select: { id: true, status: true },
        });
        if (!existing) {
          throw new NotFoundException('Telemetry dead-letter entry not found.');
        }
        throw new BadRequestException(`Dead-letter entry is already ${existing.status}.`);
      }

      const deadLetter = await tx.telemetryDeadLetter.findFirst({
        where: { id: deadLetterId, organizationId: auth.organizationId },
      });
      if (!deadLetter) {
        throw new NotFoundException('Telemetry dead-letter entry not found.');
      }

      const payload = deadLetter.payloadJson as {
        integrationConfigId?: string;
        ingestProtocol?: string;
        readings?: RawTelemetryReading[];
      };
      const integrationConfigId = payload?.integrationConfigId ?? deadLetter.integrationConfigId;
      const readings = Array.isArray(payload?.readings) ? payload.readings : [];

      if (!integrationConfigId || readings.length === 0) {
        throw new BadRequestException('Dead-letter payload contains no replayable telemetry readings.');
      }

      let jobId: string | undefined;
      if (useAsyncQueue && this.telemetryQueueService) {
        const queued = await this.telemetryQueueService.enqueueTelemetryBatch({
          organizationId: auth.organizationId,
          integrationConfigId,
          ingestProtocol: payload.ingestProtocol ?? deadLetter.ingestProtocol,
          readings,
          queuedAt: new Date().toISOString(),
        });
        jobId = queued.jobId;
      } else {
        inlineOutcome = await this.telemetryProcessor.processReadingsInTransaction(
          tx,
          auth.organizationId,
          integrationConfigId,
          readings,
        );
      }

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'TELEMETRY_DEAD_LETTER_REQUEUED',
          resourceType: 'TelemetryDeadLetter',
          resourceId: deadLetter.id,
          metadata: { integrationConfigId, readingCount: readings.length, jobId },
        },
        tx,
      );

      return {
        deadLetterId: deadLetter.id,
        status: DeadLetterStatus.REQUEUED,
        ...(jobId ? { jobId } : {}),
        ...(inlineOutcome ? { outcome: inlineOutcome } : {}),
      };
    });

    if (inlineOutcome) {
      await this.telemetryProcessor.emitPostCommitEffects(auth.organizationId, inlineOutcome);
    }

    return result;
  }

  async getQueueStatus(auth: AuthContext): Promise<QueueStatusSnapshot> {
    if (!this.telemetryQueueService) {
      const tenantDeadLetters = await computeTenantDeadLetterSummary(this.prisma, auth.organizationId);
      return {
        scope: auth.isPlatformSuperAdmin === true ? 'platform' : 'tenant',
        organizationId: auth.organizationId,
        driver: 'inline',
        workersEnabled: false,
        redisConfigured: false,
        redisHealthy: false,
        tenantDeadLetters,
      };
    }
    return this.telemetryQueueService.getQueueStatus(auth);
  }
}
