import { BadRequestException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import {
  type GpsProviderCredentialFieldSchema,
  type GpsProviderDeviceRecord,
  IngestProtocol,
  TelemetryDataSource,
} from '@fleetos/shared-types';
import {
  type AdapterHealthCheckResult,
  type GpsProviderAdapter,
  MAX_WEBHOOK_BATCH_ITEMS,
  type PollAdapterContext,
  type RawTelemetryReading,
  validateAndNormalizeAdapterCredentials,
} from './gps-provider-adapter.interface';
import { assertAllowedOemBaseUrl, executeOemJsonRequest } from './oem-http-client';

const DEFAULT_GEOTAB_SERVER = 'https://my.geotab.com';
const GEOTAB_ALLOWED_HOST_SUFFIXES = ['geotab.com'] as const;
const INITIAL_FEED_VERSION = '0000000000000000';
const DIAGNOSTIC_ODOMETER_ID = 'DiagnosticOdometerId';
const DIAGNOSTIC_IGNITION_ID = 'DiagnosticIgnitionId';
const DIAGNOSTIC_FUEL_LEVEL_ID = 'DiagnosticFuelLevelId';
const STATUS_MATCH_WINDOW_MS = 60_000;
const MAX_FEED_PAGES = 10;

function sanitizeGeotabVersion(raw: unknown, source: 'stored' | 'remote'): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    if (source === 'remote') {
      throw new BadRequestException('MyGeotab API returned a non-string feed version cursor.');
    }
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > 64 || !/^[0-9a-fA-F]+$/.test(trimmed)) {
    throw new BadRequestException(`Invalid ${source} MyGeotab feed version cursor.`);
  }
  return trimmed;
}

interface GeotabRpcError {
  message?: string;
  name?: string;
  errors?: Array<{ message?: string; name?: string }>;
}

interface GeotabRpcResponse<T> {
  result?: T;
  error?: GeotabRpcError;
}

interface GeotabSessionCredentials {
  database: string;
  userName: string;
  sessionId: string;
}

interface GeotabAuthResult {
  credentials: GeotabSessionCredentials;
  path?: string;
}

interface GeotabDevice {
  id?: string;
  name?: string;
  serialNumber?: string;
  vehicleIdentificationNumber?: string;
  licensePlate?: string;
  deviceType?: string;
}

interface GeotabLogRecord {
  id?: string;
  device?: { id?: string };
  dateTime?: string;
  latitude?: number;
  longitude?: number;
  speed?: number;
}

interface GeotabStatusData {
  device?: { id?: string };
  diagnostic?: { id?: string };
  dateTime?: string;
  data?: number;
}

interface GeotabFeedResult<T> {
  data?: T[];
  toVersion?: string;
}

export interface GeotabClientOptions {
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  allowInsecureLoopback?: boolean;
}

export interface GeotabPollOutcome {
  readings: RawTelemetryReading[];
  nextCursor: Record<string, unknown>;
  pagesFetched: number;
  updatedCredentials?: Record<string, string>;
}

function isInvalidSessionError(error: GeotabRpcError | undefined): boolean {
  if (!error) return false;
  const names = [error.name ?? '', ...(error.errors ?? []).map((e) => e.name ?? '')];
  return names.some((n) => /InvalidUserException|SessionExpired|AuthenticationException/i.test(n));
}

function safeRpcErrorSummary(error: GeotabRpcError | undefined): string {
  const raw = error?.message ?? error?.errors?.[0]?.message ?? 'MyGeotab RPC call failed.';
  return raw
    .replace(/\b(sessionId["']?\s*[:=]\s*["']?)([^"',\s}]+)/gi, '$1***')
    .replace(/\b(password["']?\s*[:=]\s*["']?)([^"',\s}]+)/gi, '$1***')
    .slice(0, 240);
}

/**
 * MyGeotab JSON-RPC API adapter grounded in official geotab.github.io contracts:
 * - POST https://<server>/apiv1 with Authenticate (sessionId + path redirect) and GetFeed
 * - Transparent single re-authentication on expired sessionId when password is configured
 * - Incremental feed cursors (`LogRecord` + `StatusData` diagnostics)
 * Completely decoupled from Samsara; honest status IMPLEMENTED_UNVERIFIED_LIVE (D-05 BLOCKED on live DB).
 */
export class GeotabGpsAdapter implements GpsProviderAdapter {
  readonly providerCode = 'GEOTAB';
  readonly supportsWebhook = false;
  readonly supportsPolling = true;
  readonly supportedProtocols = [IngestProtocol.HTTP_POLL] as const;
  readonly hardwareVerificationStatus = 'IMPLEMENTED_UNVERIFIED_LIVE' as const;
  readonly providerDescription =
    'MyGeotab JSON-RPC API adapter (implemented per official docs; live test database verification remains pending under D-05).';

  readonly credentialFields: readonly GpsProviderCredentialFieldSchema[] = [
    {
      key: 'database',
      label: 'MyGeotab Database Name',
      type: 'text',
      required: true,
      minLength: 2,
      maxLength: 120,
      placeholder: 'acme_fleet',
      description: 'Target MyGeotab database identifier.',
      autoComplete: 'off',
    },
    {
      key: 'userName',
      label: 'MyGeotab Service User Email',
      type: 'text',
      required: true,
      minLength: 3,
      maxLength: 200,
      placeholder: 'fleetos-sync@company.com',
      description: 'Least-privilege read-only MyGeotab API user.',
      autoComplete: 'off',
    },
    {
      key: 'password',
      label: 'MyGeotab Password (optional when sessionId is supplied)',
      type: 'secret',
      required: false,
      minLength: 8,
      maxLength: 256,
      placeholder: 'Service account password for automatic session renewal',
      description: 'Encrypted at rest via AES-256-GCM; used only to acquire/renew sessionId.',
      autoComplete: 'new-password',
    },
    {
      key: 'sessionId',
      label: 'MyGeotab Session ID (optional)',
      type: 'secret',
      required: false,
      minLength: 8,
      maxLength: 512,
      placeholder: 'Pre-issued MyGeotab sessionId token',
      description: 'Reused for up to 14 days; renewed via password on InvalidUserException.',
      autoComplete: 'new-password',
    },
    {
      key: 'server',
      label: 'MyGeotab Server URL (optional)',
      type: 'url',
      required: false,
      maxLength: 200,
      placeholder: 'https://my.geotab.com',
      description: 'Cluster host (defaults to https://my.geotab.com; follows Authenticate path redirect safely).',
      autoComplete: 'off',
    },
  ];

  readonly webhookSpec = null;

  constructor(private readonly clientOptions: GeotabClientOptions = {}) {}

  validateCredentials(credentials: Record<string, unknown>): void {
    this.normalizeCredentials(credentials);
  }

  normalizeCredentials(credentials: Record<string, unknown>): Record<string, string> {
    const normalized = validateAndNormalizeAdapterCredentials(this, credentials);
    if (!normalized['password'] && !normalized['sessionId']) {
      throw new BadRequestException(
        'GEOTAB requires either a password or an active sessionId.',
      );
    }
    const rawServer = normalized['server'] || DEFAULT_GEOTAB_SERVER;
    const validatedServer = assertAllowedOemBaseUrl(rawServer, {
      allowInsecureLoopback: this.clientOptions.allowInsecureLoopback,
      allowedHostSuffixes: GEOTAB_ALLOWED_HOST_SUFFIXES,
    });
    if (normalized['server']) {
      normalized['server'] = validatedServer;
    }
    return normalized;
  }

  normalizePayload(rawPayload: unknown): RawTelemetryReading[] {
    if (rawPayload === null || typeof rawPayload !== 'object') {
      throw new BadRequestException('Geotab telemetry payload must be a JSON object or array.');
    }
    const items = Array.isArray(rawPayload)
      ? rawPayload
      : Array.isArray((rawPayload as Record<string, unknown>)['data'])
        ? ((rawPayload as Record<string, unknown>)['data'] as unknown[])
        : [rawPayload];
    if (items.length > MAX_WEBHOOK_BATCH_ITEMS) {
      throw new BadRequestException(`Geotab batch exceeds ${MAX_WEBHOOK_BATCH_ITEMS} records.`);
    }

    const readings: RawTelemetryReading[] = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as GeotabLogRecord;
      const deviceId = rec.device?.id?.trim();
      if (!deviceId || typeof rec.latitude !== 'number' || typeof rec.longitude !== 'number' || !rec.dateTime) {
        continue;
      }
      if (!Number.isFinite(rec.latitude) || !Number.isFinite(rec.longitude)) continue;

      readings.push({
        deviceIdentifier: deviceId,
        latitude: rec.latitude,
        longitude: rec.longitude,
        // MyGeotab LogRecord speed is already km/h.
        speedKmh: typeof rec.speed === 'number' && Number.isFinite(rec.speed) ? rec.speed : 0,
        heading: null,
        ignitionOn: null,
        odometerKm: null,
        accuracyMeters: null,
        fuelLevelPct: null,
        sensors: null,
        ingestProtocol: IngestProtocol.HTTP_POLL,
        recordedAt: rec.dateTime.trim(),
        dataSource: TelemetryDataSource.OEM_API,
        isSimulated: false,
      });
    }
    return readings;
  }

  private resolveServerBase(server: string | undefined): string {
    const cleaned = (server || DEFAULT_GEOTAB_SERVER)
      .trim()
      .replace(/\/+$/, '')
      .replace(/\/apiv1$/i, '');
    return assertAllowedOemBaseUrl(cleaned || DEFAULT_GEOTAB_SERVER, {
      allowInsecureLoopback: this.clientOptions.allowInsecureLoopback,
      allowedHostSuffixes: GEOTAB_ALLOWED_HOST_SUFFIXES,
    });
  }

  private async rpcCall<T>(
    serverBase: string,
    method: string,
    params: Record<string, unknown>,
  ): Promise<GeotabRpcResponse<T>> {
    return executeOemJsonRequest<GeotabRpcResponse<T>>('MyGeotab', {
      method: 'POST',
      url: `${serverBase}/apiv1`,
      body: { method, params },
      ...this.clientOptions,
    });
  }

  private async authenticate(
    serverBase: string,
    creds: Record<string, string>,
  ): Promise<{ session: GeotabSessionCredentials; serverBase: string; updatedCredentials: Record<string, string> }> {
    const password = creds['password'];
    if (!password) {
      throw new UnauthorizedException('MyGeotab session expired and no password is configured for renewal.');
    }

    const res = await this.rpcCall<GeotabAuthResult>(serverBase, 'Authenticate', {
      database: creds['database'],
      userName: creds['userName'],
      password,
    });

    if (res.error || !res.result?.credentials?.sessionId) {
      const msg = safeRpcErrorSummary(res.error);
      throw new UnauthorizedException(`MyGeotab authentication failed: ${msg}`);
    }

    let nextServerBase = serverBase;
    if (
      res.result.path &&
      res.result.path.trim().length > 0 &&
      !/^ThisServer$/i.test(res.result.path.trim())
    ) {
      const candidate = /^https?:\/\//i.test(res.result.path.trim())
        ? res.result.path.trim()
        : `https://${res.result.path.trim()}`;
      nextServerBase = this.resolveServerBase(candidate);
    }

    const updatedCredentials: Record<string, string> = {
      ...creds,
      sessionId: res.result.credentials.sessionId,
      ...(nextServerBase !== DEFAULT_GEOTAB_SERVER ? { server: nextServerBase } : {}),
    };

    return {
      session: res.result.credentials,
      serverBase: nextServerBase,
      updatedCredentials,
    };
  }

  private async callWithSessionRetry<T>(
    creds: Record<string, string>,
    method: string,
    params: Record<string, unknown>,
  ): Promise<{ result: T; serverBase: string; session: GeotabSessionCredentials; updatedCredentials?: Record<string, string> }> {
    let serverBase = this.resolveServerBase(creds['server']);
    let updatedCredentials: Record<string, string> | undefined;
    let session: GeotabSessionCredentials;

    if (creds['sessionId']) {
      session = {
        database: creds['database']!,
        userName: creds['userName']!,
        sessionId: creds['sessionId'],
      };
    } else {
      const auth = await this.authenticate(serverBase, creds);
      session = auth.session;
      serverBase = auth.serverBase;
      updatedCredentials = auth.updatedCredentials;
    }

    let res = await this.rpcCall<T>(serverBase, method, { ...params, credentials: session });
    if (res.error && isInvalidSessionError(res.error) && creds['password']) {
      const renewed = await this.authenticate(serverBase, creds);
      session = renewed.session;
      serverBase = renewed.serverBase;
      updatedCredentials = renewed.updatedCredentials;
      res = await this.rpcCall<T>(serverBase, method, { ...params, credentials: session });
    }

    if (res.error) {
      if (isInvalidSessionError(res.error)) {
        throw new UnauthorizedException(`MyGeotab session rejected: ${safeRpcErrorSummary(res.error)}`);
      }
      throw new ServiceUnavailableException(`MyGeotab ${method} error: ${safeRpcErrorSummary(res.error)}`);
    }

    return {
      result: (res.result ?? {}) as T,
      serverBase,
      session,
      ...(updatedCredentials ? { updatedCredentials } : {}),
    };
  }

  async listVehicles(credentials: Record<string, unknown>): Promise<{
    devices: GpsProviderDeviceRecord[];
    updatedCredentials?: Record<string, string>;
  }> {
    const normalized = this.normalizeCredentials(credentials);
    const call = await this.callWithSessionRetry<GeotabDevice[]>(normalized, 'Get', {
      typeName: 'Device',
      resultsLimit: 1000,
    });

    const list = Array.isArray(call.result) ? call.result : [];
    const devices: GpsProviderDeviceRecord[] = [];
    for (const d of list) {
      const id = d.id?.trim();
      if (!id) continue;
      devices.push({
        deviceIdentifier: id,
        name: d.name?.trim() || null,
        imeiOrSerial: d.serialNumber?.trim() || null,
        vin: d.vehicleIdentificationNumber?.trim() || null,
        licensePlate: d.licensePlate?.trim() || null,
        hardwareModel: d.deviceType?.trim() || 'MyGeotab GO',
      });
    }

    return {
      devices,
      ...(call.updatedCredentials ? { updatedCredentials: call.updatedCredentials } : {}),
    };
  }

  async pollDevicesWithCursor(context: PollAdapterContext): Promise<GeotabPollOutcome> {
    let workingCreds = this.normalizeCredentials(context.credentials);
    let updatedCredentials: Record<string, string> | undefined;

    let logVersion =
      sanitizeGeotabVersion(context.cursor?.['logRecordFromVersion'], 'stored') ?? INITIAL_FEED_VERSION;
    let statusVersion =
      sanitizeGeotabVersion(context.cursor?.['statusDataFromVersion'], 'stored') ?? INITIAL_FEED_VERSION;

    const allLogs: GeotabLogRecord[] = [];
    let pagesFetched = 0;

    for (let page = 0; page < MAX_FEED_PAGES; page++) {
      const call = await this.callWithSessionRetry<GeotabFeedResult<GeotabLogRecord>>(
        workingCreds,
        'GetFeed',
        {
          typeName: 'LogRecord',
          fromVersion: logVersion,
          resultsLimit: 500,
        },
      );
      if (call.updatedCredentials) {
        workingCreds = call.updatedCredentials;
        updatedCredentials = call.updatedCredentials;
      }
      pagesFetched += 1;
      const rows = Array.isArray(call.result.data) ? call.result.data : [];
      allLogs.push(...rows);

      const nextVersion = sanitizeGeotabVersion(call.result.toVersion, 'remote');
      if (!nextVersion || nextVersion === logVersion || rows.length < 500) {
        if (nextVersion) logVersion = nextVersion;
        break;
      }
      logVersion = nextVersion;
    }

    // Fetch engine diagnostic feed (odometer, ignition, fuel level) across pages to enrich matching LogRecords.
    const diagnosticsByDevice = new Map<string, GeotabStatusData[]>();
    for (let statusPage = 0; statusPage < MAX_FEED_PAGES; statusPage++) {
      const statusCall = await this.callWithSessionRetry<GeotabFeedResult<GeotabStatusData>>(
        workingCreds,
        'GetFeed',
        {
          typeName: 'StatusData',
          fromVersion: statusVersion,
          resultsLimit: 500,
        },
      );
      if (statusCall.updatedCredentials) {
        workingCreds = statusCall.updatedCredentials;
        updatedCredentials = statusCall.updatedCredentials;
      }
      const statusRows = statusCall.result.data ?? [];
      for (const s of statusRows) {
        const devId = s.device?.id?.trim();
        const diagId = s.diagnostic?.id?.trim();
        if (!devId || !diagId) continue;
        if (
          diagId !== DIAGNOSTIC_ODOMETER_ID &&
          diagId !== DIAGNOSTIC_IGNITION_ID &&
          diagId !== DIAGNOSTIC_FUEL_LEVEL_ID
        ) {
          continue;
        }
        const list = diagnosticsByDevice.get(devId) ?? [];
        list.push(s);
        diagnosticsByDevice.set(devId, list);
      }

      const nextStatusVersion = sanitizeGeotabVersion(statusCall.result.toVersion, 'remote');
      if (!nextStatusVersion || nextStatusVersion === statusVersion) {
        break;
      }
      statusVersion = nextStatusVersion;
      if (statusRows.length < 500) {
        break;
      }
    }

    const readings = this.normalizePayload(allLogs);
    for (const reading of readings) {
      const devStats = diagnosticsByDevice.get(reading.deviceIdentifier);
      if (!devStats || devStats.length === 0) continue;
      const targetMs = Date.parse(reading.recordedAt);
      if (!Number.isFinite(targetMs)) continue;

      // Match nearest StatusData diagnostic reading per type within +/-60s (never overwrite closer reading with farther one).
      const bestDelta: Partial<Record<string, number>> = {};
      for (const s of devStats) {
        const sMs = s.dateTime ? Date.parse(s.dateTime) : Number.NaN;
        const delta = Math.abs(sMs - targetMs);
        if (!Number.isFinite(sMs) || delta > STATUS_MATCH_WINDOW_MS) continue;
        if (typeof s.data !== 'number' || !Number.isFinite(s.data)) continue;
        const diagId = s.diagnostic?.id;
        if (!diagId) continue;
        const prevBest = bestDelta[diagId];
        if (prevBest !== undefined && delta >= prevBest) continue;

        if (diagId === DIAGNOSTIC_ODOMETER_ID && s.data >= 0) {
          reading.odometerKm = Math.round((s.data / 1000) * 100) / 100;
          bestDelta[diagId] = delta;
        } else if (diagId === DIAGNOSTIC_IGNITION_ID) {
          reading.ignitionOn = s.data >= 0.5;
          bestDelta[diagId] = delta;
        } else if (diagId === DIAGNOSTIC_FUEL_LEVEL_ID && s.data >= 0 && s.data <= 100) {
          reading.fuelLevelPct = s.data;
          bestDelta[diagId] = delta;
        }
      }
    }

    return {
      readings,
      nextCursor: {
        logRecordFromVersion: logVersion,
        statusDataFromVersion: statusVersion,
        lastSyncAt: new Date().toISOString(),
      },
      pagesFetched,
      ...(updatedCredentials ? { updatedCredentials } : {}),
    };
  }

  async pollDevices(context: PollAdapterContext): Promise<RawTelemetryReading[]> {
    const outcome = await this.pollDevicesWithCursor(context);
    return outcome.readings;
  }

  async checkAccountHealth(credentials: Record<string, unknown>): Promise<AdapterHealthCheckResult> {
    try {
      const normalized = this.normalizeCredentials(credentials);
      const call = await this.callWithSessionRetry<GeotabDevice[]>(normalized, 'Get', {
        typeName: 'Device',
        resultsLimit: 1,
      });
      return {
        healthy: true,
        detail: 'MyGeotab JSON-RPC session authentication and Device feed check succeeded.',
        ...(call.updatedCredentials ? { updatedCredentials: call.updatedCredentials } : {}),
      };
    } catch (error) {
      return {
        healthy: false,
        detail: error instanceof Error ? error.message : 'MyGeotab connectivity check failed.',
      };
    }
  }
}
