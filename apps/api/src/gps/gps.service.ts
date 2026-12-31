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
  DataOrigin as PrismaDataOrigin,
  DeadLetterStatus as PrismaDeadLetterStatus,
  DeviceConnectionStatus as PrismaDeviceConnectionStatus,
  GpsIntegrationMode as PrismaGpsIntegrationMode,
  HardwareOwnershipMode as PrismaHardwareOwnershipMode,
  TelemetryDataSource as PrismaTelemetryDataSource,
  VehicleStatus,
} from '@prisma/client';
import {
  AuthContext,
  classifyLocationStatus,
  DataOrigin,
  DeadLetterStatus,
  DeviceConnectionStatus,
  evaluateGpsDeviceCompleteness,
  GpsDeviceSyncResultView,
  GpsDeviceView,
  GpsIntegrationMode,
  GpsProviderCatalogView,
  GpsProviderDeviceRecord,
  GpsProviderSyncResultView,
  HardwareOwnershipMode,
  IngestProtocol,
  IntegrationConfigView,
  type IntegrationConnectionStatus,
  type IntegrationVerificationResult,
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
  type GpsProviderAdapter,
  WEBHOOK_REPLAY_WINDOW_MS,
  type RawTelemetryReading,
  type WebhookRequestHeaders,
} from './adapters/gps-provider-adapter.interface';
import {
  createDefaultGpsAdapterRegistry,
  createDefaultProtocolAdapterRegistry,
} from './adapters/default-registries';
import { selectPrimaryVehicleGpsDevice, sortGpsDevicesByFreshness } from './gps-selection.helper';

export const MAX_WEBHOOK_PAYLOAD_BYTES = 262_144; // 256 KB
const DEFAULT_LIVE_TRACKING_MAX_VEHICLES = 1_000;
const HARD_LIVE_TRACKING_MAX_VEHICLES = 5_000;

export function resolveLiveTrackingLimit(): number {
  const parsed = Number(process.env.LIVE_TRACKING_MAX_VEHICLES ?? DEFAULT_LIVE_TRACKING_MAX_VEHICLES);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_LIVE_TRACKING_MAX_VEHICLES;
  }
  return Math.min(Math.max(Math.trunc(parsed), 1), HARD_LIVE_TRACKING_MAX_VEHICLES);
}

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
  UpdateIntegrationCredentialsDto,
} from './dto/gps.dto';
import { IngestOutcome, TelemetryProcessorService } from './telemetry-processor.service';
import {
  computeDeviceConnectionStatus,
  normalizeSensorsRecord,
} from './telemetry-validator';

@Injectable()
export class GpsService {
  private readonly adapterRegistry = createDefaultGpsAdapterRegistry();
  private readonly protocolRegistry = createDefaultProtocolAdapterRegistry();
  private readonly activeSyncConfigs = new Set<string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly encryptionService: EncryptionService,
    private readonly entitlementService: EntitlementService,
    private readonly auditService: AuditService,
    private readonly telemetryProcessor: TelemetryProcessorService,
    @Optional() private readonly telemetryQueueService?: TelemetryQueueService,
  ) {}

  private isSimulatorDisabledInProduction(mode: PrismaGpsIntegrationMode | string): boolean {
    return (
      mode === PrismaGpsIntegrationMode.SIMULATOR &&
      process.env.NODE_ENV === 'production' &&
      process.env.ENABLE_GPS_SIMULATOR !== 'true'
    );
  }

  private normalizeAdapterCredentials(
    adapter: GpsProviderAdapter,
    rawCredentials: Record<string, unknown>,
  ): Record<string, string> {
    if (typeof adapter.normalizeCredentials === 'function') {
      return adapter.normalizeCredentials(rawCredentials);
    }
    adapter.validateCredentials(rawCredentials);
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(rawCredentials)) {
      if (typeof v === 'string') {
        out[k] = v.trim();
      }
    }
    return out;
  }

  private deriveIntegrationView(
    row: {
      id: string;
      organizationId: string;
      name: string;
      ownershipMode: PrismaHardwareOwnershipMode | HardwareOwnershipMode;
      status: string;
      lastSyncedAt: Date | null;
      createdAt: Date;
      credentialsEncrypted?: string;
      provider: {
        code: string;
        name: string;
        integrationMode: PrismaGpsIntegrationMode | GpsIntegrationMode;
        isActive?: boolean;
      };
      _count?: { devices?: number };
    },
    auditTrail: Array<{ action: string; createdAt: Date; metadataJson?: unknown }>,
    credentialCheckError?: string | null,
    pollingHealth?: { healthy: boolean; detail?: string },
  ): IntegrationConfigView {
    const adapter = this.adapterRegistry.find(row.provider.code);
    const simulatorDisabled = this.isSimulatorDisabledInProduction(row.provider.integrationMode);
    const isAdapterSupported =
      Boolean(adapter) &&
      row.provider.isActive !== false &&
      adapter?.hardwareVerificationStatus !== 'PENDING_HARDWARE_SPEC' &&
      !simulatorDisabled;

    const latestFailure = auditTrail.find((entry) => entry.action === 'GPS_WEBHOOK_AUTH_FAILED');
    const latestRotation = auditTrail.find(
      (entry) => entry.action === 'GPS_INTEGRATION_CREDENTIALS_ROTATED',
    );
    const latestLiveCheck = auditTrail.find((entry) => {
      if (entry.action !== 'GPS_INTEGRATION_VERIFICATION_CHECKED') return false;
      const meta =
        entry.metadataJson && typeof entry.metadataJson === 'object'
          ? (entry.metadataJson as { verified?: unknown; liveHealthChecked?: unknown })
          : null;
      return meta?.verified === true && meta?.liveHealthChecked === true;
    });
    const failureMeta =
      latestFailure?.metadataJson && typeof latestFailure.metadataJson === 'object'
        ? (latestFailure.metadataJson as { reason?: unknown })
        : null;
    const failureReason =
      typeof failureMeta?.reason === 'string' && failureMeta.reason.trim().length > 0
        ? failureMeta.reason.trim()
        : null;

    const lastSyncedAt = row.lastSyncedAt;
    const rotatedAfterLastSync =
      Boolean(latestRotation) && (!lastSyncedAt || latestRotation!.createdAt > lastSyncedAt);
    const failedAfterLastSyncOrRotation =
      Boolean(latestFailure) &&
      (!lastSyncedAt || latestFailure!.createdAt > lastSyncedAt) &&
      (!latestRotation || latestFailure!.createdAt > latestRotation.createdAt) &&
      (!latestLiveCheck || latestFailure!.createdAt > latestLiveCheck.createdAt);
    const verifiedByLiveHealthCheck =
      Boolean(pollingHealth?.healthy) ||
      (Boolean(latestLiveCheck) &&
        (!latestRotation || latestLiveCheck!.createdAt > latestRotation.createdAt) &&
        (!latestFailure || latestLiveCheck!.createdAt > latestFailure.createdAt));

    let connectionStatus: IntegrationConnectionStatus;
    let connectionStatusDetail: string;

    if (row.provider.integrationMode === PrismaGpsIntegrationMode.SIMULATOR) {
      if (simulatorDisabled) {
        connectionStatus = 'UNSUPPORTED';
        connectionStatusDetail =
          'Development GPS simulator is disabled in production (ENABLE_GPS_SIMULATOR is not true).';
      } else {
        connectionStatus = 'SIMULATOR_DEV';
        connectionStatusDetail = lastSyncedAt
          ? 'Development simulator active (simulated telemetry only — never production GPS hardware).'
          : 'Development simulator configured (simulated telemetry only — not a live hardware connection).';
      }
    } else if (!isAdapterSupported || !adapter) {
      connectionStatus = 'UNSUPPORTED';
      connectionStatusDetail =
        'Provider adapter is not implemented in runtime or awaits verified hardware/API documentation.';
    } else if (row.status !== 'ACTIVE') {
      connectionStatus = 'FAILED';
      connectionStatusDetail = `Integration status is ${row.status}; activate integration to receive telemetry.`;
    } else if (credentialCheckError) {
      connectionStatus = 'FAILED';
      connectionStatusDetail = credentialCheckError;
    } else if (failedAfterLastSyncOrRotation) {
      connectionStatus = 'FAILED';
      connectionStatusDetail = failureReason
        ? `Latest inbound webhook verification failed: ${failureReason}`
        : 'Latest inbound webhook verification failed.';
    } else if (lastSyncedAt && !rotatedAfterLastSync) {
      connectionStatus = 'VERIFIED';
      connectionStatusDetail = `Telemetry verified and synced at ${lastSyncedAt.toISOString()}.`;
    } else if (verifiedByLiveHealthCheck) {
      connectionStatus = 'VERIFIED';
      connectionStatusDetail =
        pollingHealth?.detail ??
        'Live provider API connectivity check succeeded under AES-256-GCM credentials; awaiting telemetry sync.';
    } else if (rotatedAfterLastSync) {
      connectionStatus = 'SAVED_UNVERIFIED';
      connectionStatusDetail =
        'Updated credentials saved with AES-256-GCM encryption; awaiting verified webhook delivery or provider sync.';
    } else if (adapter.hardwareVerificationStatus === 'IMPLEMENTED_UNVERIFIED_LIVE') {
      connectionStatus = 'SAVED_UNVERIFIED';
      connectionStatusDetail =
        'Adapter implemented per official vendor docs; credentials encrypted with AES-256-GCM. Run verify/sync against a live account to confirm connectivity.';
    } else {
      connectionStatus = 'SAVED_UNVERIFIED';
      connectionStatusDetail = adapter.supportsWebhook
        ? `Credentials saved with AES-256-GCM encryption; awaiting first signed webhook request at /api/v1/gps/webhooks/${row.id}.`
        : 'Configuration saved with AES-256-GCM encryption; connection verification pending.';
    }

    const supportsWebhook = Boolean(adapter?.supportsWebhook);
    return {
      id: row.id,
      organizationId: row.organizationId,
      providerCode: row.provider.code,
      providerName: row.provider.name,
      name: row.name,
      ownershipMode: row.ownershipMode as unknown as HardwareOwnershipMode,
      status: row.status,
      lastSyncedAt: lastSyncedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      integrationMode: row.provider.integrationMode as unknown as GpsIntegrationMode,
      connectionStatus,
      connectionStatusDetail,
      lastErrorAt: failedAfterLastSyncOrRotation ? latestFailure!.createdAt.toISOString() : null,
      supportsWebhook,
      supportsPolling: Boolean(adapter?.supportsPolling),
      supportedProtocols: adapter ? [...adapter.supportedProtocols] : [],
      hardwareVerificationStatus: adapter?.hardwareVerificationStatus ?? 'PENDING_HARDWARE_SPEC',
      webhookIngestPath: supportsWebhook ? `/api/v1/gps/webhooks/${row.id}` : null,
      webhookSpec: adapter?.webhookSpec ?? null,
      hasCredentials: Boolean(row.credentialsEncrypted),
      ...(row._count?.devices !== undefined ? { deviceCount: row._count.devices } : {}),
    };
  }

  async listProviders(): Promise<GpsProviderCatalogView[]> {
    const rows = await this.prisma.gpsProvider.findMany({
      where: { isActive: true },
      orderBy: { code: 'asc' },
    });
    return rows.map((r) => {
      const adapter = this.adapterRegistry.find(r.code);
      const simulatorDisabled = this.isSimulatorDisabledInProduction(r.integrationMode);

      if (!adapter || adapter.hardwareVerificationStatus === 'PENDING_HARDWARE_SPEC') {
        return {
          id: r.id,
          code: r.code,
          name: r.name,
          integrationMode: r.integrationMode as unknown as GpsIntegrationMode,
          requiresApproval: r.requiresApproval,
          isActive: r.isActive,
          isSupported: false,
          unsupportedReason:
            'Provider adapter is not implemented in runtime or awaits verified vendor/hardware specifications.',
          supportsWebhook: false,
          supportsPolling: false,
          supportedProtocols: [],
          hardwareVerificationStatus: 'PENDING_HARDWARE_SPEC' as const,
          credentialFields: [],
          webhookSpec: null,
          providerDescription: r.name,
        };
      }

      if (simulatorDisabled) {
        return {
          id: r.id,
          code: r.code,
          name: r.name,
          integrationMode: r.integrationMode as unknown as GpsIntegrationMode,
          requiresApproval: r.requiresApproval,
          isActive: r.isActive,
          isSupported: false,
          unsupportedReason:
            'Development GPS simulator is disabled in production environments (ENABLE_GPS_SIMULATOR is not enabled).',
          supportsWebhook: false,
          supportsPolling: false,
          supportedProtocols: [...adapter.supportedProtocols],
          hardwareVerificationStatus: adapter.hardwareVerificationStatus,
          credentialFields: [],
          webhookSpec: null,
          providerDescription: adapter.providerDescription,
        };
      }

      return {
        id: r.id,
        code: r.code,
        name: r.name,
        integrationMode: r.integrationMode as unknown as GpsIntegrationMode,
        requiresApproval: r.requiresApproval,
        isActive: r.isActive,
        isSupported: true,
        unsupportedReason: null,
        supportsWebhook: adapter.supportsWebhook,
        supportsPolling: adapter.supportsPolling,
        supportedProtocols: [...adapter.supportedProtocols],
        hardwareVerificationStatus: adapter.hardwareVerificationStatus,
        credentialFields: [...adapter.credentialFields],
        webhookSpec: adapter.webhookSpec,
        providerDescription: adapter.providerDescription,
      };
    });
  }

  async listIntegrations(auth: AuthContext): Promise<IntegrationConfigView[]> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.integrationConfig.findMany({
        where: { organizationId: auth.organizationId },
        include: {
          provider: true,
          _count: { select: { devices: true } },
        },
        orderBy: { createdAt: 'desc' },
      });

      const configIds = rows.map((row) => row.id);
      const audits =
        configIds.length > 0 && typeof tx.auditLog?.findMany === 'function'
          ? await tx.auditLog.findMany({
              where: {
                organizationId: auth.organizationId,
                resourceType: 'IntegrationConfig',
                resourceId: { in: configIds },
                action: {
                  in: [
                    'GPS_WEBHOOK_AUTH_FAILED',
                    'GPS_INTEGRATION_CREDENTIALS_ROTATED',
                    'GPS_INTEGRATION_VERIFICATION_CHECKED',
                  ],
                },
              },
              orderBy: { createdAt: 'desc' },
              take: 100,
              select: {
                resourceId: true,
                action: true,
                createdAt: true,
                metadataJson: true,
              },
            })
          : [];

      const auditsByConfig = new Map<
        string,
        Array<{ action: string; createdAt: Date; metadataJson?: unknown }>
      >();
      for (const audit of audits) {
        if (!audit.resourceId) continue;
        const list = auditsByConfig.get(audit.resourceId) ?? [];
        list.push(audit);
        auditsByConfig.set(audit.resourceId, list);
      }

      // Never return decrypted credentials or webhookSecretHash.
      return rows.map((row) =>
        this.deriveIntegrationView(row, auditsByConfig.get(row.id) ?? []),
      );
    });
  }

  async createIntegration(
    auth: AuthContext,
    dto: CreateIntegrationConfigDto,
  ): Promise<IntegrationConfigView> {
    const providerCode = dto.providerCode.trim().toUpperCase();
    const adapter = this.adapterRegistry.get(providerCode);
    if (adapter.hardwareVerificationStatus === 'PENDING_HARDWARE_SPEC') {
      throw new BadRequestException(
        `GPS provider ${providerCode} is not yet supported for onboarding.`,
      );
    }

    const provider = await this.prisma.gpsProvider.findUnique({
      where: { code: providerCode },
    });
    if (!provider || !provider.isActive) {
      throw new NotFoundException(`GPS provider ${providerCode} is not available.`);
    }

    if (this.isSimulatorDisabledInProduction(provider.integrationMode)) {
      throw new ForbiddenException('GPS simulator is disabled in production environments.');
    }

    const normalizedCredentials = this.normalizeAdapterCredentials(adapter, dto.credentials);
    const webhookSecret =
      typeof normalizedCredentials['webhookSecret'] === 'string'
        ? normalizedCredentials['webhookSecret']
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
            JSON.stringify(normalizedCredentials),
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
          metadata: {
            providerCode,
            ownershipMode: dto.ownershipMode,
            credentialFieldKeys: Object.keys(normalizedCredentials),
          },
        },
        tx,
      );

      return this.deriveIntegrationView(created, []);
    });
  }

  async updateIntegrationCredentials(
    auth: AuthContext,
    integrationId: string,
    dto: UpdateIntegrationCredentialsDto,
  ): Promise<IntegrationConfigView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.integrationConfig.findFirst({
        where: { id: integrationId, organizationId: auth.organizationId },
        include: { provider: true },
      });
      if (!existing) {
        throw new NotFoundException('Integration configuration not found.');
      }

      const providerCode = existing.provider.code;
      const adapter = this.adapterRegistry.get(providerCode);
      if (
        !existing.provider.isActive ||
        adapter.hardwareVerificationStatus === 'PENDING_HARDWARE_SPEC'
      ) {
        throw new BadRequestException(
          `GPS provider ${providerCode} is not supported for credential configuration.`,
        );
      }
      if (this.isSimulatorDisabledInProduction(existing.provider.integrationMode)) {
        throw new ForbiddenException('GPS simulator is disabled in production environments.');
      }

      const normalizedCredentials = this.normalizeAdapterCredentials(adapter, dto.credentials);
      const webhookSecret =
        typeof normalizedCredentials['webhookSecret'] === 'string'
          ? normalizedCredentials['webhookSecret']
          : null;
      const webhookSecretHash = webhookSecret
        ? this.encryptionService.hashOpaqueToken(webhookSecret)
        : null;

      const updated = await tx.integrationConfig.update({
        where: { id: existing.id },
        data: {
          credentialsEncrypted: this.encryptionService.encryptSecret(
            JSON.stringify(normalizedCredentials),
            `${auth.organizationId}:${providerCode}`,
          ),
          webhookSecretHash,
        },
        include: { provider: true },
      });

      const rotatedAt = new Date();
      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'GPS_INTEGRATION_CREDENTIALS_ROTATED',
          resourceType: 'IntegrationConfig',
          resourceId: updated.id,
          metadata: {
            providerCode,
            credentialFieldKeys: Object.keys(normalizedCredentials),
          },
        },
        tx,
      );

      return this.deriveIntegrationView(updated, [
        {
          action: 'GPS_INTEGRATION_CREDENTIALS_ROTATED',
          createdAt: rotatedAt,
          metadataJson: {},
        },
      ]);
    });
  }

  async verifyIntegration(
    auth: AuthContext,
    integrationId: string,
  ): Promise<IntegrationVerificationResult> {
    const checkedAt = new Date().toISOString();

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const row = await tx.integrationConfig.findFirst({
        where: { id: integrationId, organizationId: auth.organizationId },
        include: { provider: true },
      });
      if (!row) {
        throw new NotFoundException('Integration configuration not found.');
      }

      const adapter = this.adapterRegistry.find(row.provider.code);
      let credentialCheckError: string | null = null;
      let pollingHealth: { healthy: boolean; detail?: string } | undefined;

      if (
        adapter &&
        row.provider.isActive &&
        adapter.hardwareVerificationStatus !== 'PENDING_HARDWARE_SPEC' &&
        !this.isSimulatorDisabledInProduction(row.provider.integrationMode)
      ) {
        try {
          const decryptedRaw = this.encryptionService.decryptSecret(
            row.credentialsEncrypted,
            `${auth.organizationId}:${row.provider.code}`,
          );
          const parsed = JSON.parse(decryptedRaw) as Record<string, unknown>;
          const normalized = this.normalizeAdapterCredentials(adapter, parsed);

          if (
            adapter.supportsWebhook &&
            (!adapter.supportsPolling ||
              Boolean(normalized['webhookSecret']) ||
              Boolean(row.webhookSecretHash))
          ) {
            const secret = normalized['webhookSecret'];
            const expectedHash = secret
              ? this.encryptionService.hashOpaqueToken(secret)
              : null;
            const rawSecret = parsed['webhookSecret'];
            const legacyRawHash =
              typeof rawSecret === 'string'
                ? this.encryptionService.hashOpaqueToken(rawSecret)
                : null;
            const hashMatches =
              Boolean(expectedHash && row.webhookSecretHash === expectedHash) ||
              Boolean(legacyRawHash && row.webhookSecretHash === legacyRawHash);
            if (!hashMatches) {
              credentialCheckError =
                'Stored webhook secret hash mismatch; rotate webhook credentials to restore verification.';
            }
          }
          if (adapter.supportsPolling && typeof adapter.checkAccountHealth === 'function') {
            const health = await adapter.checkAccountHealth(normalized);
            if (health.updatedCredentials) {
              await tx.integrationConfig.update({
                where: { id: row.id },
                data: {
                  credentialsEncrypted: this.encryptionService.encryptSecret(
                    JSON.stringify(health.updatedCredentials),
                    `${auth.organizationId}:${row.provider.code}`,
                  ),
                },
              });
            }
            if (health.healthy) {
              pollingHealth = { healthy: true, detail: health.detail };
            } else if (!credentialCheckError) {
              credentialCheckError =
                health.detail ?? 'Live provider connectivity verification failed.';
            }
          }
        } catch (err) {
          credentialCheckError =
            err instanceof BadRequestException
              ? err.message
              : 'Stored encrypted credentials could not be decrypted or failed provider validation.';
        }
      }

      const auditTrail =
        typeof tx.auditLog?.findMany === 'function'
          ? await tx.auditLog.findMany({
              where: {
                organizationId: auth.organizationId,
                resourceType: 'IntegrationConfig',
                resourceId: row.id,
                action: {
                  in: [
                    'GPS_WEBHOOK_AUTH_FAILED',
                    'GPS_INTEGRATION_CREDENTIALS_ROTATED',
                    'GPS_INTEGRATION_VERIFICATION_CHECKED',
                  ],
                },
              },
              orderBy: { createdAt: 'desc' },
              take: 25,
              select: {
                action: true,
                createdAt: true,
                metadataJson: true,
              },
            })
          : [];

      const view = this.deriveIntegrationView(
        row,
        auditTrail,
        credentialCheckError,
        pollingHealth,
      );
      const connectionStatus = view.connectionStatus ?? 'SAVED_UNVERIFIED';
      const verified = connectionStatus === 'VERIFIED';

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'GPS_INTEGRATION_VERIFICATION_CHECKED',
          resourceType: 'IntegrationConfig',
          resourceId: row.id,
          metadata: {
            providerCode: row.provider.code,
            connectionStatus,
            verified,
            liveHealthChecked: Boolean(pollingHealth?.healthy),
          },
        },
        tx,
      );

      return {
        integrationId: row.id,
        providerCode: row.provider.code,
        connectionStatus,
        verified,
        checkedAt,
        detail: view.connectionStatusDetail ?? '',
        webhookIngestPath: view.webhookIngestPath ?? null,
        webhookSpec: view.webhookSpec ?? null,
      };
    });
  }

  private toDeviceView(
    row: {
      id: string;
      organizationId: string;
      integrationConfigId: string;
      vehicleId: string | null;
      deviceIdentifier: string;
      imeiOrSerial: string | null;
      hardwareModel: string | null;
      lastTelemetryAt: Date | null;
      lastLatitude?: number | null;
      lastLongitude?: number | null;
      lastSpeedKmh?: number | null;
      lastHeading?: number | null;
      dataOrigin?: string;
      isSimulated: boolean;
      vehicle?: { registrationNumber: string } | null;
    },
    now = new Date(),
  ): GpsDeviceView {
    const connectionStatus = computeDeviceConnectionStatus(row.lastTelemetryAt, now);
    const locationClassification = classifyLocationStatus(row.lastTelemetryAt, true, now);
    return {
      id: row.id,
      organizationId: row.organizationId,
      integrationConfigId: row.integrationConfigId,
      vehicleId: row.vehicleId,
      assignedVehicleRegistration: row.vehicle?.registrationNumber ?? null,
      deviceIdentifier: row.deviceIdentifier,
      imeiOrSerial: row.imeiOrSerial,
      hardwareModel: row.hardwareModel,
      connectionStatus,
      locationClassification,
      lastTelemetryAt: row.lastTelemetryAt?.toISOString() ?? null,
      lastLatitude: row.lastLatitude ?? null,
      lastLongitude: row.lastLongitude ?? null,
      lastSpeedKmh: row.lastSpeedKmh ?? null,
      lastHeading: row.lastHeading ?? null,
      dataOrigin: (row.dataOrigin as DataOrigin | undefined) ?? DataOrigin.PRODUCTION,
      isSimulated: row.isSimulated,
      completeness: evaluateGpsDeviceCompleteness({
        vehicleId: row.vehicleId,
        lastTelemetryAt: row.lastTelemetryAt,
        connectionStatus,
      }),
    };
  }

  async listDevices(auth: AuthContext): Promise<GpsDeviceView[]> {
    const now = new Date();
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const rows = await tx.gpsDevice.findMany({
        where: { organizationId: auth.organizationId },
        include: { vehicle: { select: { registrationNumber: true } } },
        orderBy: [
          { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
          { updatedAt: 'desc' },
          { id: 'desc' },
        ],
      });

      return rows.map((row) => this.toDeviceView(row, now));
    });
  }

  async registerDevice(auth: AuthContext, dto: RegisterGpsDeviceDto): Promise<GpsDeviceView> {
    const normalizedIdentifier = dto.deviceIdentifier.trim();

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const integration = await tx.integrationConfig.findFirst({
        where: { id: dto.integrationConfigId, organizationId: auth.organizationId },
        include: { provider: true },
      });
      if (!integration) {
        throw new NotFoundException('Integration configuration not found.');
      }

      const deviceOrigin = integration.dataOrigin ?? PrismaDataOrigin.PRODUCTION;
      if (deviceOrigin !== PrismaDataOrigin.DEMONSTRATION) {
        await this.entitlementService.assertGpsDeviceQuota(auth.organizationId, tx);
      }

      if (dto.vehicleId) {
        const vehicle = await tx.vehicle.findFirst({
          where: { id: dto.vehicleId, organizationId: auth.organizationId, archivedAt: null },
          select: { id: true, dataOrigin: true },
        });
        if (!vehicle) throw new NotFoundException('Vehicle not found in organization.');
        if ((vehicle.dataOrigin ?? PrismaDataOrigin.PRODUCTION) !== deviceOrigin) {
          throw new BadRequestException(
            'Cannot mix demonstration and production devices/vehicles.',
          );
        }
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
        integration.provider.integrationMode === PrismaGpsIntegrationMode.SIMULATOR ||
        deviceOrigin === PrismaDataOrigin.DEMONSTRATION;

      const created = await tx.gpsDevice.create({
        data: {
          organizationId: auth.organizationId,
          integrationConfigId: integration.id,
          vehicleId: dto.vehicleId ?? null,
          deviceIdentifier: normalizedIdentifier,
          imeiOrSerial: dto.imeiOrSerial?.trim() ?? null,
          hardwareModel: dto.hardwareModel?.trim() ?? null,
          dataOrigin: deviceOrigin,
          isSimulated,
        },
        include: { vehicle: { select: { registrationNumber: true } } },
      });

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'GPS_DEVICE_REGISTERED',
          resourceType: 'GpsDevice',
          resourceId: created.id,
          metadata: { deviceIdentifier: normalizedIdentifier, isSimulated, vehicleId: created.vehicleId },
        },
        tx,
      );

      return this.toDeviceView(created);
    });
  }

  async pairDevice(
    auth: AuthContext,
    deviceId: string,
    dto: PairGpsDeviceDto,
  ): Promise<GpsDeviceView> {
    const reconcileFromDate = dto.reconcileFrom ? new Date(dto.reconcileFrom) : undefined;
    if (reconcileFromDate && Number.isNaN(reconcileFromDate.getTime())) {
      throw new BadRequestException('Invalid reconcileFrom ISO timestamp.');
    }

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

      const deviceOrigin = device.dataOrigin ?? PrismaDataOrigin.PRODUCTION;
      const vehicleOrigin = vehicle.dataOrigin ?? PrismaDataOrigin.PRODUCTION;
      if (deviceOrigin !== vehicleOrigin) {
        throw new BadRequestException(
          'Cannot pair a demonstration GPS device to a production vehicle (or vice versa).',
        );
      }

      const updated = await tx.gpsDevice.update({
        where: { id: device.id },
        data: { vehicleId: vehicle.id },
        include: { vehicle: { select: { registrationNumber: true } } },
      });

      let reconciledEventsCount = 0;
      if (dto.reconcileUnassignedTelemetry) {
        const reconciled = await tx.telemetryEvent.updateMany({
          where: {
            organizationId: auth.organizationId,
            deviceId: device.id,
            vehicleId: null,
            ...(reconcileFromDate ? { recordedAt: { gte: reconcileFromDate } } : {}),
          },
          data: { vehicleId: vehicle.id },
        });
        reconciledEventsCount = reconciled.count;

        if (
          device.lastLatitude !== null &&
          device.lastLongitude !== null &&
          device.lastTelemetryAt !== null &&
          (!reconcileFromDate || device.lastTelemetryAt >= reconcileFromDate)
        ) {
          const existingLoc = await tx.vehicleLocation.findUnique({
            where: { vehicleId: vehicle.id },
            select: { recordedAt: true },
          });
          if (!existingLoc || device.lastTelemetryAt >= existingLoc.recordedAt) {
            const sensors = normalizeSensorsRecord(device.lastSensorsJson);
            await tx.vehicleLocation.upsert({
              where: { vehicleId: vehicle.id },
              update: {
                deviceId: device.id,
                latitude: device.lastLatitude,
                longitude: device.lastLongitude,
                speedKmh: device.lastSpeedKmh ?? 0,
                heading: device.lastHeading ?? null,
                ignitionOn: device.lastIgnitionOn ?? null,
                odometerKm: device.lastOdometerKm ?? null,
                accuracyMeters: device.lastAccuracyMeters ?? null,
                fuelLevelPct: device.lastFuelLevelPct ?? null,
                sensorsJson: sensors ?? undefined,
                ingestProtocol: device.lastIngestProtocol ?? null,
                dataSource:
                  device.lastDataSource ??
                  (device.isSimulated
                    ? PrismaTelemetryDataSource.SIMULATOR
                    : PrismaTelemetryDataSource.WEBHOOK),
                dataOrigin: deviceOrigin,
                isSimulated: device.isSimulated,
                connectionStatus: computeDeviceConnectionStatus(
                  device.lastTelemetryAt,
                ) as unknown as PrismaDeviceConnectionStatus,
                recordedAt: device.lastTelemetryAt,
              },
              create: {
                organizationId: auth.organizationId,
                vehicleId: vehicle.id,
                deviceId: device.id,
                latitude: device.lastLatitude,
                longitude: device.lastLongitude,
                speedKmh: device.lastSpeedKmh ?? 0,
                heading: device.lastHeading ?? null,
                ignitionOn: device.lastIgnitionOn ?? null,
                odometerKm: device.lastOdometerKm ?? null,
                accuracyMeters: device.lastAccuracyMeters ?? null,
                fuelLevelPct: device.lastFuelLevelPct ?? null,
                sensorsJson: sensors ?? undefined,
                ingestProtocol: device.lastIngestProtocol ?? null,
                dataSource:
                  device.lastDataSource ??
                  (device.isSimulated
                    ? PrismaTelemetryDataSource.SIMULATOR
                    : PrismaTelemetryDataSource.WEBHOOK),
                dataOrigin: deviceOrigin,
                isSimulated: device.isSimulated,
                connectionStatus: computeDeviceConnectionStatus(
                  device.lastTelemetryAt,
                ) as unknown as PrismaDeviceConnectionStatus,
                recordedAt: device.lastTelemetryAt,
              },
            });
          }
        }
      }

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: dto.reconcileUnassignedTelemetry
            ? 'GPS_DEVICE_PAIRED_AND_RECONCILED'
            : 'GPS_DEVICE_PAIRED',
          resourceType: 'GpsDevice',
          resourceId: device.id,
          metadata: {
            vehicleId: vehicle.id,
            reconcileUnassignedTelemetry: Boolean(dto.reconcileUnassignedTelemetry),
            reconciledEventsCount,
          },
        },
        tx,
      );

      return this.toDeviceView(updated);
    });
  }

  async unpairDevice(auth: AuthContext, deviceId: string): Promise<GpsDeviceView> {
    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      const existing = await tx.gpsDevice.findFirst({
        where: { id: deviceId, organizationId: auth.organizationId },
      });
      if (!existing) throw new NotFoundException('GPS device not found.');

      const previousVehicleId = existing.vehicleId;
      const updated = await tx.gpsDevice.update({
        where: { id: existing.id },
        data: { vehicleId: null },
        include: { vehicle: { select: { registrationNumber: true } } },
      });

      if (previousVehicleId) {
        if (typeof tx.gpsDevice.findMany === 'function') {
          const remaining = await tx.gpsDevice.findMany({
            where: {
              organizationId: auth.organizationId,
              vehicleId: previousVehicleId,
            },
            orderBy: [
              { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
              { updatedAt: 'desc' },
              { id: 'desc' },
            ],
          });
          const fallbackDevice = sortGpsDevicesByFreshness(remaining).find(
            (d) => d.lastTelemetryAt !== null && d.lastLatitude !== null && d.lastLongitude !== null,
          );
          if (fallbackDevice && fallbackDevice.lastTelemetryAt && typeof tx.vehicleLocation?.upsert === 'function') {
            const sensors = normalizeSensorsRecord(fallbackDevice.lastSensorsJson);
            await tx.vehicleLocation.upsert({
              where: { vehicleId: previousVehicleId },
              update: {
                deviceId: fallbackDevice.id,
                latitude: fallbackDevice.lastLatitude!,
                longitude: fallbackDevice.lastLongitude!,
                speedKmh: fallbackDevice.lastSpeedKmh ?? 0,
                heading: fallbackDevice.lastHeading ?? null,
                ignitionOn: fallbackDevice.lastIgnitionOn ?? null,
                odometerKm: fallbackDevice.lastOdometerKm ?? null,
                accuracyMeters: fallbackDevice.lastAccuracyMeters ?? null,
                fuelLevelPct: fallbackDevice.lastFuelLevelPct ?? null,
                sensorsJson: sensors ?? undefined,
                ingestProtocol: fallbackDevice.lastIngestProtocol ?? null,
                dataSource:
                  fallbackDevice.lastDataSource ??
                  (fallbackDevice.isSimulated
                    ? PrismaTelemetryDataSource.SIMULATOR
                    : PrismaTelemetryDataSource.WEBHOOK),
                dataOrigin: fallbackDevice.dataOrigin ?? PrismaDataOrigin.PRODUCTION,
                isSimulated: fallbackDevice.isSimulated,
                connectionStatus: computeDeviceConnectionStatus(
                  fallbackDevice.lastTelemetryAt,
                ) as unknown as PrismaDeviceConnectionStatus,
                recordedAt: fallbackDevice.lastTelemetryAt,
              },
              create: {
                organizationId: auth.organizationId,
                vehicleId: previousVehicleId,
                deviceId: fallbackDevice.id,
                latitude: fallbackDevice.lastLatitude!,
                longitude: fallbackDevice.lastLongitude!,
                speedKmh: fallbackDevice.lastSpeedKmh ?? 0,
                heading: fallbackDevice.lastHeading ?? null,
                ignitionOn: fallbackDevice.lastIgnitionOn ?? null,
                odometerKm: fallbackDevice.lastOdometerKm ?? null,
                accuracyMeters: fallbackDevice.lastAccuracyMeters ?? null,
                fuelLevelPct: fallbackDevice.lastFuelLevelPct ?? null,
                sensorsJson: sensors ?? undefined,
                ingestProtocol: fallbackDevice.lastIngestProtocol ?? null,
                dataSource:
                  fallbackDevice.lastDataSource ??
                  (fallbackDevice.isSimulated
                    ? PrismaTelemetryDataSource.SIMULATOR
                    : PrismaTelemetryDataSource.WEBHOOK),
                dataOrigin: fallbackDevice.dataOrigin ?? PrismaDataOrigin.PRODUCTION,
                isSimulated: fallbackDevice.isSimulated,
                connectionStatus: computeDeviceConnectionStatus(
                  fallbackDevice.lastTelemetryAt,
                ) as unknown as PrismaDeviceConnectionStatus,
                recordedAt: fallbackDevice.lastTelemetryAt,
              },
            });
          } else if (typeof tx.vehicleLocation?.deleteMany === 'function') {
            await tx.vehicleLocation.deleteMany({
              where: {
                organizationId: auth.organizationId,
                vehicleId: previousVehicleId,
                deviceId: existing.id,
              },
            });
          }
        }

        await this.auditService.record(
          {
            organizationId: auth.organizationId,
            actorUserId: auth.userId,
            action: 'GPS_DEVICE_UNPAIRED',
            resourceType: 'GpsDevice',
            resourceId: existing.id,
            metadata: { previousVehicleId },
          },
          tx,
        );
      }

      return this.toDeviceView(updated);
    });
  }

  async getDeviceHistory(
    auth: AuthContext,
    deviceId: string,
    optionsOrLimit:
      | number
      | { limit?: number; from?: string; to?: string; order?: 'asc' | 'desc' } = 200,
  ): Promise<Array<Omit<NormalizedTelemetry, 'vehicleId'> & { vehicleId: string | null }>> {
    const opts =
      typeof optionsOrLimit === 'number' ? { limit: optionsOrLimit } : optionsOrLimit;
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
      const device = await tx.gpsDevice.findFirst({
        where: { id: deviceId, organizationId: auth.organizationId },
        select: { id: true, deviceIdentifier: true },
      });
      if (!device) {
        throw new NotFoundException('GPS device not found.');
      }

      const rows = await tx.telemetryEvent.findMany({
        where: {
          organizationId: auth.organizationId,
          deviceId: device.id,
          ...(fromDate || toDate
            ? {
                recordedAt: {
                  ...(fromDate ? { gte: fromDate } : {}),
                  ...(toDate ? { lte: toDate } : {}),
                },
              }
            : {}),
        },
        orderBy: { recordedAt: opts.order === 'asc' ? 'asc' : 'desc' },
        take: safeLimit,
      });

      return rows.map((r) => ({
        vehicleId: r.vehicleId ?? null,
        deviceId: r.deviceId,
        deviceIdentifier: device.deviceIdentifier,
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
          gpsDevices: {
            select: {
              id: true,
              deviceIdentifier: true,
              lastTelemetryAt: true,
              updatedAt: true,
              lastLatitude: true,
              lastLongitude: true,
              lastSpeedKmh: true,
              lastHeading: true,
              lastIgnitionOn: true,
              lastOdometerKm: true,
              lastAccuracyMeters: true,
              lastFuelLevelPct: true,
              lastSensorsJson: true,
              lastIngestProtocol: true,
              lastDataSource: true,
              isSimulated: true,
            },
            orderBy: [
              { lastTelemetryAt: { sort: 'desc', nulls: 'last' } },
              { updatedAt: 'desc' },
              { id: 'desc' },
            ],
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
        take: resolveLiveTrackingLimit(),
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
        const configuredDevices = Array.isArray(v.gpsDevices) ? v.gpsDevices : [];
        const configuredDeviceCount = configuredDevices.length;
        const hasConfiguredGps = configuredDeviceCount > 0;
        const primaryDevice = selectPrimaryVehicleGpsDevice(
          configuredDevices.filter(
            (d) => d.lastTelemetryAt !== null && d.lastLatitude !== null && d.lastLongitude !== null,
          ),
        );
        const dataOrigin =
          ((v as { dataOrigin?: string }).dataOrigin as DataOrigin | undefined) ??
          DataOrigin.PRODUCTION;

        const useDeviceSnapshotFallback =
          primaryDevice &&
          primaryDevice.lastTelemetryAt &&
          primaryDevice.lastLatitude !== null &&
          primaryDevice.lastLatitude !== undefined &&
          primaryDevice.lastLongitude !== null &&
          primaryDevice.lastLongitude !== undefined &&
          (!v.location || primaryDevice.lastTelemetryAt.getTime() > v.location.recordedAt.getTime());

        if (useDeviceSnapshotFallback) {
          const snapshotAt = primaryDevice.lastTelemetryAt!;
          const connectionStatus = computeDeviceConnectionStatus(snapshotAt, now);
          const locationClassification = classifyLocationStatus(snapshotAt, hasConfiguredGps, now);
          const fallbackSource = (primaryDevice.lastDataSource ??
            (primaryDevice.isSimulated
              ? TelemetryDataSource.SIMULATOR
              : TelemetryDataSource.WEBHOOK)) as TelemetryDataSource;
          return {
            vehicleId: v.id,
            registrationNumber: v.registrationNumber,
            vehicleName: v.name,
            vehicleType: v.vehicleType,
            assignedDriverName,
            activeTrip,
            lastUpdatedAt: snapshotAt.toISOString(),
            connectionStatus,
            locationClassification,
            hasConfiguredGps,
            configuredDeviceCount,
            dataOrigin,
            isSimulated: Boolean(primaryDevice.isSimulated || dataOrigin === DataOrigin.DEMONSTRATION),
            dataSource: fallbackSource,
            telemetry: {
              vehicleId: v.id,
              deviceId: primaryDevice.id,
              deviceIdentifier: primaryDevice.deviceIdentifier ?? primaryDevice.id,
              latitude: primaryDevice.lastLatitude!,
              longitude: primaryDevice.lastLongitude!,
              speedKmh: primaryDevice.lastSpeedKmh ?? 0,
              heading: primaryDevice.lastHeading ?? null,
              ignitionOn: primaryDevice.lastIgnitionOn ?? null,
              odometerKm: primaryDevice.lastOdometerKm ?? null,
              accuracyMeters: primaryDevice.lastAccuracyMeters ?? null,
              ...(primaryDevice.lastFuelLevelPct !== null && primaryDevice.lastFuelLevelPct !== undefined
                ? { fuelLevelPct: primaryDevice.lastFuelLevelPct }
                : {}),
              ...(normalizeSensorsRecord(primaryDevice.lastSensorsJson)
                ? { sensors: normalizeSensorsRecord(primaryDevice.lastSensorsJson) }
                : {}),
              ...(primaryDevice.lastIngestProtocol
                ? { ingestProtocol: primaryDevice.lastIngestProtocol as IngestProtocol }
                : {}),
              recordedAt: snapshotAt.toISOString(),
              dataSource: fallbackSource,
              isSimulated: Boolean(primaryDevice.isSimulated),
              connectionStatus,
            },
          };
        }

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
            locationClassification: classifyLocationStatus(null, hasConfiguredGps, now),
            hasConfiguredGps,
            configuredDeviceCount,
            dataOrigin,
            isSimulated: dataOrigin === DataOrigin.DEMONSTRATION,
            dataSource: null,
          };
        }

        const connectionStatus = computeDeviceConnectionStatus(v.location.recordedAt, now);
        const locationClassification = classifyLocationStatus(
          v.location.recordedAt,
          hasConfiguredGps,
          now,
        );
        return {
          vehicleId: v.id,
          registrationNumber: v.registrationNumber,
          vehicleName: v.name,
          vehicleType: v.vehicleType,
          assignedDriverName,
          activeTrip,
          lastUpdatedAt: v.location.recordedAt.toISOString(),
          connectionStatus,
          locationClassification,
          hasConfiguredGps,
          configuredDeviceCount,
          dataOrigin,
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
        vehicleId: r.vehicleId ?? vehicleId,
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
      const normalizedHeaders: WebhookRequestHeaders = {
        ...request.headers,
        ...(integration.provider.code === 'SAMSARA'
          ? {
              webhookSignature: request.headers.samsaraSignature ?? request.headers.webhookSignature,
              webhookTimestamp: request.headers.samsaraTimestamp ?? request.headers.webhookTimestamp,
              webhookId: request.headers.samsaraEventId ?? request.headers.webhookId,
            }
          : {}),
      };
      verified = adapter.verifyWebhookRequest({
        rawBody: request.rawBody,
        secret,
        headers: normalizedHeaders,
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
          if (typeof tx.organization?.findUnique === 'function') {
            const org = await tx.organization.findUnique({
              where: { id: integration.organizationId },
              select: { status: true },
            });
            if (org?.status === 'SUSPENDED') {
              throw new ForbiddenException('Organization is suspended.');
            }
          }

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

  listProtocols() {
    return this.protocolRegistry.listCapabilities();
  }

  /**
   * Synchronizes vehicles/devices discovered from an OEM polling integration (Samsara/Geotab)
   * strictly inside the authenticated tenant's RLS transaction and GPS device quota.
   * Never maps or overwrites devices belonging to another organization or integration config.
   */
  async syncIntegrationDevices(
    auth: AuthContext,
    integrationId: string,
  ): Promise<GpsDeviceSyncResultView> {
    const config = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) =>
      tx.integrationConfig.findFirst({
        where: { id: integrationId, organizationId: auth.organizationId },
        include: { provider: true },
      }),
    );
    if (!config) {
      throw new NotFoundException('Integration configuration not found.');
    }
    if (config.status !== 'ACTIVE') {
      throw new BadRequestException(`Integration is ${config.status}; activate it before syncing devices.`);
    }
    const adapter = this.adapterRegistry.get(config.provider.code);
    if (!adapter.supportsPolling || typeof adapter.listVehicles !== 'function') {
      throw new BadRequestException(
        `GPS provider ${config.provider.code} does not support remote vehicle/device synchronization.`,
      );
    }

    const decrypted = JSON.parse(
      this.encryptionService.decryptSecret(
        config.credentialsEncrypted,
        `${auth.organizationId}:${config.provider.code}`,
      ),
    ) as Record<string, unknown>;

    const result = await adapter.listVehicles(decrypted);
    const devices: GpsProviderDeviceRecord[] = Array.isArray(result) ? result : result.devices;
    const updatedCredentials = !Array.isArray(result) ? result.updatedCredentials : undefined;

    return this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
      if (updatedCredentials) {
        await tx.integrationConfig.update({
          where: { id: config.id },
          data: {
            credentialsEncrypted: this.encryptionService.encryptSecret(
              JSON.stringify(updatedCredentials),
              `${auth.organizationId}:${config.provider.code}`,
            ),
          },
        });
      }

      let created = 0;
      let updated = 0;
      let skippedExisting = 0;

      for (const remote of devices) {
        const identifier = remote.deviceIdentifier?.trim();
        if (!identifier) continue;

        const existing = await tx.gpsDevice.findUnique({
          where: {
            organizationId_deviceIdentifier: {
              organizationId: auth.organizationId,
              deviceIdentifier: identifier,
            },
          },
        });

        if (existing) {
          if (existing.integrationConfigId !== config.id) {
            skippedExisting += 1;
            continue;
          }
          await tx.gpsDevice.update({
            where: { id: existing.id },
            data: {
              imeiOrSerial: remote.imeiOrSerial?.trim() || existing.imeiOrSerial,
              hardwareModel: remote.hardwareModel?.trim() || existing.hardwareModel,
            },
          });
          updated += 1;
          continue;
        }

        await this.entitlementService.assertGpsDeviceQuota(auth.organizationId, tx);
        await tx.gpsDevice.create({
          data: {
            organizationId: auth.organizationId,
            integrationConfigId: config.id,
            deviceIdentifier: identifier,
            imeiOrSerial: remote.imeiOrSerial?.trim() || null,
            hardwareModel: remote.hardwareModel?.trim() || null,
            isSimulated: false,
          },
        });
        created += 1;
      }

      await this.auditService.record(
        {
          organizationId: auth.organizationId,
          actorUserId: auth.userId,
          action: 'GPS_INTEGRATION_DEVICES_SYNCED',
          resourceType: 'IntegrationConfig',
          resourceId: config.id,
          metadata: {
            providerCode: config.provider.code,
            discovered: devices.length,
            created,
            updated,
            skippedExisting,
          },
        },
        tx,
      );

      return {
        integrationId: config.id,
        providerCode: config.provider.code,
        discovered: devices.length,
        created,
        updated,
        skippedExisting,
      };
    });
  }

  /**
   * Executes incremental cursor-based telemetry sync for OEM polling adapters (Samsara/Geotab).
   * Non-secret feed cursors persist in `sync_cursor_json`; refreshed sessionIds re-encrypt inside `credentials_encrypted`.
   */
  async syncIntegrationTelemetry(
    auth: AuthContext,
    integrationId: string,
  ): Promise<GpsProviderSyncResultView> {
    if (this.activeSyncConfigs.has(integrationId)) {
      throw new ConflictException(
        'Telemetry synchronization is already in progress for this integration.',
      );
    }
    this.activeSyncConfigs.add(integrationId);
    try {
      const config = await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) =>
        tx.integrationConfig.findFirst({
          where: { id: integrationId, organizationId: auth.organizationId },
          include: { provider: true },
        }),
      );
      if (!config) {
        throw new NotFoundException('Integration configuration not found.');
      }
      if (config.status !== 'ACTIVE') {
        throw new BadRequestException(`Integration is ${config.status}; activate it before syncing.`);
      }

      const adapter = this.adapterRegistry.get(config.provider.code);
      if (!adapter.supportsPolling || typeof adapter.pollDevicesWithCursor !== 'function') {
        throw new BadRequestException(
          `GPS provider ${config.provider.code} does not support cursor-based telemetry polling.`,
        );
      }

      const decrypted = JSON.parse(
        this.encryptionService.decryptSecret(
          config.credentialsEncrypted,
          `${auth.organizationId}:${config.provider.code}`,
        ),
      ) as Record<string, unknown>;

      const rawCursor =
        config.syncCursorJson && typeof config.syncCursorJson === 'object' && !Array.isArray(config.syncCursorJson)
          ? (config.syncCursorJson as Record<string, unknown>)
          : null;

      const pollOutcome = await adapter.pollDevicesWithCursor({
        organizationId: auth.organizationId,
        integrationConfigId: config.id,
        credentials: decrypted,
        cursor: rawCursor,
      });

      let ingestOutcome;
      try {
        ingestOutcome =
          pollOutcome.readings.length > 0
            ? await this.telemetryProcessor.processReadings(
                auth.organizationId,
                config.id,
                pollOutcome.readings,
              )
            : { accepted: 0, duplicates: 0, rejected: 0, telemetry: [] };
      } catch (error) {
        if (pollOutcome.updatedCredentials) {
          try {
            await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
              await tx.integrationConfig.update({
                where: { id: config.id },
                data: {
                  credentialsEncrypted: this.encryptionService.encryptSecret(
                    JSON.stringify(pollOutcome.updatedCredentials),
                    `${auth.organizationId}:${config.provider.code}`,
                  ),
                },
              });
            });
          } catch {
            // Preserve original telemetry ingestion failure.
          }
        }
        throw error;
      }

      const syncedAt = new Date();
      const shouldAdvanceCursor =
        pollOutcome.readings.length === 0 ||
        ingestOutcome.accepted > 0 ||
        ingestOutcome.duplicates > 0;
      const safeCursor: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(pollOutcome.nextCursor)) {
        if (/secret|token|password|session/i.test(k)) continue;
        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) {
          safeCursor[k] = v;
        }
      }

      const effectiveLastSyncedAt = shouldAdvanceCursor
        ? syncedAt
        : config.lastSyncedAt ?? null;
      const cursorUpdated = shouldAdvanceCursor && Object.keys(safeCursor).length > 0;

      if (shouldAdvanceCursor || pollOutcome.updatedCredentials) {
        await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
          await tx.integrationConfig.update({
            where: { id: config.id },
            data: {
              ...(shouldAdvanceCursor
                ? {
                    lastSyncedAt: syncedAt,
                    syncCursorJson: safeCursor as unknown as object,
                  }
                : {}),
              ...(pollOutcome.updatedCredentials
                ? {
                    credentialsEncrypted: this.encryptionService.encryptSecret(
                      JSON.stringify(pollOutcome.updatedCredentials),
                      `${auth.organizationId}:${config.provider.code}`,
                    ),
                  }
                : {}),
            },
          });

          await this.auditService.record(
            {
              organizationId: auth.organizationId,
              actorUserId: auth.userId,
              action: 'GPS_INTEGRATION_SYNCED',
              resourceType: 'IntegrationConfig',
              resourceId: config.id,
              metadata: {
                providerCode: config.provider.code,
                accepted: ingestOutcome.accepted,
                duplicates: ingestOutcome.duplicates,
                rejected: ingestOutcome.rejected,
                pagesFetched: pollOutcome.pagesFetched,
                cursorUpdated,
                sessionRefreshed: Boolean(pollOutcome.updatedCredentials),
              },
            },
            tx,
          );
        });
      } else {
        await this.prisma.runInTenantTransaction(auth.organizationId, async (tx) => {
          await this.auditService.record(
            {
              organizationId: auth.organizationId,
              actorUserId: auth.userId,
              action: 'GPS_INTEGRATION_SYNCED',
              resourceType: 'IntegrationConfig',
              resourceId: config.id,
              metadata: {
                providerCode: config.provider.code,
                accepted: ingestOutcome.accepted,
                duplicates: ingestOutcome.duplicates,
                rejected: ingestOutcome.rejected,
                pagesFetched: pollOutcome.pagesFetched,
                cursorUpdated: false,
                sessionRefreshed: false,
              },
            },
            tx,
          );
        });
      }

      return {
        integrationId: config.id,
        providerCode: config.provider.code,
        accepted: ingestOutcome.accepted,
        duplicates: ingestOutcome.duplicates,
        rejected: ingestOutcome.rejected,
        pagesFetched: pollOutcome.pagesFetched,
        lastSyncedAt: effectiveLastSyncedAt ? effectiveLastSyncedAt.toISOString() : null,
        cursorUpdated,
      };
    } finally {
      this.activeSyncConfigs.delete(integrationId);
    }
  }
}
