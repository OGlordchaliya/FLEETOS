import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  type GpsProviderCredentialFieldSchema,
  type GpsProviderDeviceRecord,
  type GpsProviderWebhookSpec,
  IngestProtocol,
  TelemetryDataSource,
} from '@fleetos/shared-types';
import {
  type AdapterHealthCheckResult,
  type GpsProviderAdapter,
  MAX_WEBHOOK_BATCH_ITEMS,
  type PollAdapterContext,
  type RawTelemetryReading,
  type VerifiedWebhookMetadata,
  type VerifyWebhookInput,
  validateAndNormalizeAdapterCredentials,
  WEBHOOK_MAX_FUTURE_SKEW_MS,
  WEBHOOK_REPLAY_WINDOW_MS,
} from './gps-provider-adapter.interface';
import { assertAllowedOemBaseUrl, executeOemJsonRequest } from './oem-http-client';

const DEFAULT_SAMSARA_BASE_URL = 'https://api.samsara.com';
const SAMSARA_ALLOWED_HOST_SUFFIXES = ['samsara.com'] as const;
const MPH_TO_KMH = 1.609344;
const MAX_FEED_PAGES = 20;
const MAX_CURSOR_LENGTH = 2048;

function sanitizeSamsaraCursor(raw: unknown, source: 'stored' | 'remote'): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    if (source === 'remote') {
      throw new BadRequestException('Samsara API returned a non-string pagination cursor.');
    }
    return undefined;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (trimmed.length > MAX_CURSOR_LENGTH || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new BadRequestException(`Invalid ${source} Samsara pagination cursor.`);
  }
  return trimmed;
}

interface SamsaraPagination {
  endCursor?: string;
  hasNextPage?: boolean;
}

interface SamsaraVehicleItem {
  id?: string | number;
  name?: string;
  vin?: string;
  licensePlate?: string;
  serial?: string;
  externalIds?: Record<string, string>;
}

interface SamsaraStatPoint {
  time?: string;
  value?: unknown;
}

interface SamsaraGpsPoint {
  time?: string;
  latitude?: number;
  longitude?: number;
  speedMilesPerHour?: number;
  headingDegrees?: number;
  isEcuSpeed?: boolean;
  reverseGeo?: { formattedLocation?: string };
}

interface SamsaraVehicleStatRow {
  id?: string | number;
  name?: string;
  gps?: SamsaraGpsPoint | SamsaraGpsPoint[];
  engineStates?: SamsaraStatPoint | SamsaraStatPoint[];
  obdOdometerMeters?: SamsaraStatPoint | SamsaraStatPoint[];
  fuelPercents?: SamsaraStatPoint | SamsaraStatPoint[];
}

export interface SamsaraClientOptions {
  fetchFn?: typeof fetch;
  sleepFn?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  maxRetries?: number;
  baseBackoffMs?: number;
  allowInsecureLoopback?: boolean;
}

function getLatestStat<T extends { time?: string }>(entry: T | T[] | undefined): T | null {
  if (!entry) return null;
  if (!Array.isArray(entry)) return entry;
  if (entry.length === 0) return null;
  let best = entry[0]!;
  let bestMs = best.time ? Date.parse(best.time) : Number.NEGATIVE_INFINITY;
  for (let i = 1; i < entry.length; i++) {
    const candidate = entry[i]!;
    const ms = candidate.time ? Date.parse(candidate.time) : Number.NEGATIVE_INFINITY;
    if (Number.isFinite(ms) && (!Number.isFinite(bestMs) || ms >= bestMs)) {
      best = candidate;
      bestMs = ms;
    }
  }
  return best;
}

function decodeSamsaraWebhookSecret(secret: string): Buffer {
  const trimmed = secret.trim();
  if (!/^[A-Za-z0-9+/=_-]+$/.test(trimmed)) {
    throw new UnauthorizedException('Malformed Samsara base64 webhook secretKey.');
  }
  // Support standard and URL-safe base64 encodings as configured in Samsara webhook secrets.
  const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
  const decoded = Buffer.from(normalized, 'base64');
  if (decoded.byteLength < 8) {
    throw new UnauthorizedException('Decoded Samsara webhook secretKey is too short.');
  }
  return decoded;
}

function mapEngineStateToIgnition(raw: unknown): { ignitionOn: boolean | null; label: string | null } {
  if (typeof raw !== 'string') return { ignitionOn: null, label: null };
  const normalized = raw.trim();
  if (/^on$/i.test(normalized)) return { ignitionOn: true, label: 'On' };
  if (/^idle$/i.test(normalized)) return { ignitionOn: true, label: 'Idle' };
  if (/^off$/i.test(normalized)) return { ignitionOn: false, label: 'Off' };
  return { ignitionOn: null, label: normalized || null };
}

/**
 * Samsara API v2 adapter grounded in official developers.samsara.com contracts:
 * - Bearer auth (`apiToken`) + optional base64 webhook `secretKey` (`X-Samsara-Signature`)
 * - Cursor pagination (`after` / `endCursor` / `hasNextPage`, including empty-page continuation)
 * - Unit conversions: mph -> km/h, obdOdometerMeters -> km
 * Honest status: IMPLEMENTED_UNVERIFIED_LIVE (live sandbox account remains BLOCKED under D-04).
 */
export class SamsaraGpsAdapter implements GpsProviderAdapter {
  readonly providerCode = 'SAMSARA';
  readonly supportsWebhook = true;
  readonly supportsPolling = true;
  readonly supportedProtocols = [IngestProtocol.HTTP_POLL, IngestProtocol.WEBHOOK] as const;
  readonly hardwareVerificationStatus = 'IMPLEMENTED_UNVERIFIED_LIVE' as const;
  readonly providerDescription =
    'Samsara API v2 adapter (implemented per official docs; live sandbox verification remains pending under D-04).';

  readonly credentialFields: readonly GpsProviderCredentialFieldSchema[] = [
    {
      key: 'apiToken',
      label: 'Samsara API Token',
      type: 'secret',
      required: true,
      minLength: 16,
      maxLength: 512,
      placeholder: 'samsara_api_...',
      description: 'Read-only API token scoped to Vehicles & Vehicle Stats (Bearer auth).',
      autoComplete: 'new-password',
    },
    {
      key: 'webhookSecret',
      label: 'Samsara Webhook Secret Key (Base64, optional)',
      type: 'secret',
      required: false,
      minLength: 16,
      maxLength: 256,
      placeholder: 'Base64 secretKey from Samsara webhook settings',
      description:
        'Used to verify X-Samsara-Signature (v1=HMAC-SHA256(base64Decode(secretKey), "v1:" + X-Samsara-Timestamp + ":" + rawBody)).',
      autoComplete: 'new-password',
    },
    {
      key: 'baseUrl',
      label: 'Samsara API Region URL (optional)',
      type: 'url',
      required: false,
      maxLength: 200,
      placeholder: 'https://api.samsara.com (or https://api.eu.samsara.com)',
      description: 'Defaults to US cloud https://api.samsara.com.',
      autoComplete: 'off',
    },
  ];

  readonly webhookSpec: GpsProviderWebhookSpec = {
    timestampHeader: 'x-samsara-timestamp',
    signatureHeader: 'x-samsara-signature',
    signatureFormat: 'v1=<64-hex-HMAC-SHA256> (key = base64-decoded secretKey)',
    signingPayloadSpec: 'v1:${X-Samsara-Timestamp}:<rawBodyBytes>',
    replayNonceHeader: 'x-samsara-event-id',
    payloadShapeDescription:
      'Samsara vehicle stats/alert webhook JSON envelope or /fleet/vehicles/stats/feed data array.',
  };

  constructor(private readonly clientOptions: SamsaraClientOptions = {}) {}

  validateCredentials(credentials: Record<string, unknown>): void {
    this.normalizeCredentials(credentials);
  }

  normalizeCredentials(credentials: Record<string, unknown>): Record<string, string> {
    const normalized = validateAndNormalizeAdapterCredentials(this, credentials);
    const rawBase = normalized['baseUrl'] || DEFAULT_SAMSARA_BASE_URL;
    const validatedBase = assertAllowedOemBaseUrl(rawBase, {
      allowInsecureLoopback: this.clientOptions.allowInsecureLoopback,
      allowedHostSuffixes: SAMSARA_ALLOWED_HOST_SUFFIXES,
    });
    if (normalized['baseUrl']) {
      normalized['baseUrl'] = validatedBase;
    }
    if (normalized['webhookSecret']) {
      try {
        decodeSamsaraWebhookSecret(normalized['webhookSecret']);
      } catch (err) {
        throw new BadRequestException(
          err instanceof Error
            ? err.message
            : 'Invalid SAMSARA webhookSecret (expected valid base64 key >= 16 bytes)',
        );
      }
    }
    return normalized;
  }

  verifyWebhookRequest(input: VerifyWebhookInput): VerifiedWebhookMetadata {
    const now = input.now ?? new Date();
    const rawTimestamp = (input.headers.webhookTimestamp ?? input.headers.fleetosTimestamp)?.trim() ?? '';
    if (!rawTimestamp) {
      throw new UnauthorizedException('Missing X-Samsara-Timestamp header.');
    }

    const parsedDate = /^\d{10}$/.test(rawTimestamp)
      ? new Date(Number(rawTimestamp) * 1000)
      : /^\d{13}$/.test(rawTimestamp)
        ? new Date(Number(rawTimestamp))
        : new Date(rawTimestamp);
    if (Number.isNaN(parsedDate.getTime())) {
      throw new UnauthorizedException('Malformed X-Samsara-Timestamp header.');
    }
    const ageMs = now.getTime() - parsedDate.getTime();
    if (ageMs > WEBHOOK_REPLAY_WINDOW_MS || -ageMs > WEBHOOK_MAX_FUTURE_SKEW_MS) {
      throw new UnauthorizedException('Samsara webhook timestamp is outside allowed replay window.');
    }

    const sigHeader = (input.headers.webhookSignature ?? input.headers.fleetosSignature)?.trim() ?? '';
    if (!/^v1=/i.test(sigHeader)) {
      throw new UnauthorizedException('Missing or invalid X-Samsara-Signature header.');
    }
    const providedHex = sigHeader.slice(3).trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(providedHex)) {
      throw new UnauthorizedException('Malformed Samsara HMAC-SHA256 signature digest.');
    }

    const keyBytes = decodeSamsaraWebhookSecret(input.secret);
    const signedBytes = Buffer.concat([Buffer.from(`v1:${rawTimestamp}:`, 'utf8'), input.rawBody]);
    const expected = createHmac('sha256', keyBytes).update(signedBytes).digest();
    const provided = Buffer.from(providedHex, 'hex');
    if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
      throw new UnauthorizedException('Invalid X-Samsara-Signature HMAC digest.');
    }

    const rawEventId = input.headers.webhookId ?? input.headers.fleetosNonce;
    const eventId = rawEventId?.trim();
    if (
      rawEventId !== undefined &&
      (!eventId || eventId.length < 4 || eventId.length > 200 || /[\u0000-\u001f\u007f\s]/.test(eventId))
    ) {
      throw new UnauthorizedException('Malformed X-Samsara-Event-Id replay header.');
    }
    const replayKey = eventId
      ? createHash('sha256').update(`samsara:event:${eventId}`, 'utf8').digest('hex')
      : createHash('sha256')
          .update(`samsara:${rawTimestamp}:${createHash('sha256').update(input.rawBody).digest('hex')}:${providedHex}`, 'utf8')
          .digest('hex');

    return { requestTimestamp: parsedDate, replayKey };
  }

  normalizePayload(rawPayload: unknown, ingestProtocol: IngestProtocol = IngestProtocol.WEBHOOK): RawTelemetryReading[] {
    if (rawPayload === null || typeof rawPayload !== 'object') {
      throw new BadRequestException('Samsara telemetry payload must be a JSON object or array.');
    }

    const rows = this.extractRows(rawPayload);
    if (rows.length === 0) {
      return [];
    }
    if (rows.length > MAX_WEBHOOK_BATCH_ITEMS) {
      throw new BadRequestException(`Samsara telemetry batch exceeds ${MAX_WEBHOOK_BATCH_ITEMS} records.`);
    }

    const readings: RawTelemetryReading[] = [];
    for (const row of rows) {
      const reading = this.normalizeStatsRow(row, ingestProtocol);
      if (reading) readings.push(reading);
    }

    if (readings.length === 0 && ingestProtocol === IngestProtocol.WEBHOOK) {
      throw new BadRequestException('Samsara webhook payload contained no valid GPS readings.');
    }
    return readings;
  }

  private extractRows(rawPayload: unknown): SamsaraVehicleStatRow[] {
    if (Array.isArray(rawPayload)) {
      return rawPayload as SamsaraVehicleStatRow[];
    }
    const obj = rawPayload as Record<string, unknown>;
    if (Array.isArray(obj['data'])) {
      return obj['data'] as SamsaraVehicleStatRow[];
    }
    if (obj['data'] && typeof obj['data'] === 'object') {
      const dataObj = obj['data'] as Record<string, unknown>;
      if (dataObj['vehicle'] && typeof dataObj['vehicle'] === 'object') {
        return [dataObj['vehicle'] as SamsaraVehicleStatRow];
      }
      return [dataObj as SamsaraVehicleStatRow];
    }
    if (obj['vehicle'] && typeof obj['vehicle'] === 'object') {
      return [obj['vehicle'] as SamsaraVehicleStatRow];
    }
    return [obj as SamsaraVehicleStatRow];
  }

  private normalizeStatsRow(
    row: SamsaraVehicleStatRow,
    ingestProtocol: IngestProtocol,
  ): RawTelemetryReading | null {
    const rawId = row.id !== undefined && row.id !== null ? String(row.id).trim() : '';
    const gps = getLatestStat(row.gps);
    if (!rawId || !gps) return null;
    if (typeof gps.latitude !== 'number' || !Number.isFinite(gps.latitude)) return null;
    if (typeof gps.longitude !== 'number' || !Number.isFinite(gps.longitude)) return null;
    if (typeof gps.time !== 'string' || gps.time.trim().length === 0) return null;

    const speedKmh =
      typeof gps.speedMilesPerHour === 'number' && Number.isFinite(gps.speedMilesPerHour)
        ? Math.round(gps.speedMilesPerHour * MPH_TO_KMH * 100) / 100
        : 0;
    const heading =
      typeof gps.headingDegrees === 'number' && Number.isFinite(gps.headingDegrees)
        ? gps.headingDegrees
        : null;

    const enginePoint = getLatestStat(row.engineStates);
    const engine = mapEngineStateToIgnition(enginePoint?.value);

    const odoPoint = getLatestStat(row.obdOdometerMeters);
    const odometerKm =
      typeof odoPoint?.value === 'number' && Number.isFinite(odoPoint.value) && odoPoint.value >= 0
        ? Math.round((odoPoint.value / 1000) * 100) / 100
        : null;

    const fuelPoint = getLatestStat(row.fuelPercents);
    const fuelLevelPct =
      typeof fuelPoint?.value === 'number' &&
      Number.isFinite(fuelPoint.value) &&
      fuelPoint.value >= 0 &&
      fuelPoint.value <= 100
        ? fuelPoint.value
        : null;

    const sensors: Record<string, string | number | boolean | null> = {};
    if (typeof gps.isEcuSpeed === 'boolean') sensors['isEcuSpeed'] = gps.isEcuSpeed;
    if (engine.label) sensors['engineState'] = engine.label;
    if (row.name) sensors['vehicleName'] = row.name.slice(0, 120);

    return {
      deviceIdentifier: rawId,
      latitude: gps.latitude,
      longitude: gps.longitude,
      speedKmh,
      heading,
      ignitionOn: engine.ignitionOn,
      odometerKm,
      accuracyMeters: null,
      fuelLevelPct,
      sensors: Object.keys(sensors).length > 0 ? sensors : null,
      ingestProtocol,
      recordedAt: gps.time.trim(),
      dataSource: TelemetryDataSource.OEM_API,
      isSimulated: false,
    };
  }

  private resolveBaseUrl(normalizedCreds: Record<string, string>): string {
    return assertAllowedOemBaseUrl(normalizedCreds['baseUrl'] || DEFAULT_SAMSARA_BASE_URL, {
      allowInsecureLoopback: this.clientOptions.allowInsecureLoopback,
      allowedHostSuffixes: SAMSARA_ALLOWED_HOST_SUFFIXES,
    });
  }

  async listVehicles(credentials: Record<string, unknown>): Promise<GpsProviderDeviceRecord[]> {
    const normalized = this.normalizeCredentials(credentials);
    const baseUrl = this.resolveBaseUrl(normalized);
    const token = normalized['apiToken']!;
    const devices: GpsProviderDeviceRecord[] = [];
    let afterCursor: string | undefined;

    for (let page = 0; page < MAX_FEED_PAGES; page++) {
      const qs = new URLSearchParams({ limit: '512' });
      if (afterCursor) qs.set('after', afterCursor);

      const res = await executeOemJsonRequest<{
        data?: SamsaraVehicleItem[];
        pagination?: SamsaraPagination;
      }>('Samsara', {
        method: 'GET',
        url: `${baseUrl}/fleet/vehicles?${qs.toString()}`,
        headers: { Authorization: `Bearer ${token}` },
        ...this.clientOptions,
      });

      for (const item of res.data ?? []) {
        const id = item.id !== undefined && item.id !== null ? String(item.id).trim() : '';
        if (!id) continue;
        devices.push({
          deviceIdentifier: id,
          name: item.name?.trim() || null,
          imeiOrSerial: item.serial?.trim() || null,
          vin: item.vin?.trim() || null,
          licensePlate: item.licensePlate?.trim() || null,
          hardwareModel: 'Samsara Vehicle Gateway',
        });
      }

      const nextCursor = sanitizeSamsaraCursor(res.pagination?.endCursor, 'remote');
      if (!res.pagination?.hasNextPage || !nextCursor || nextCursor === afterCursor) break;
      afterCursor = nextCursor;
    }

    return devices;
  }

  async pollDevicesWithCursor(
    context: PollAdapterContext,
  ): Promise<{ readings: RawTelemetryReading[]; nextCursor: Record<string, unknown>; pagesFetched: number }> {
    const normalized = this.normalizeCredentials(context.credentials);
    const baseUrl = this.resolveBaseUrl(normalized);
    const token = normalized['apiToken']!;

    let afterCursor = sanitizeSamsaraCursor(context.cursor?.['endCursor'], 'stored');
    const readings: RawTelemetryReading[] = [];
    let pagesFetched = 0;

    for (let page = 0; page < MAX_FEED_PAGES; page++) {
      const qs = new URLSearchParams({
        types: 'gps,engineStates,obdOdometerMeters,fuelPercents',
      });
      if (afterCursor) qs.set('after', afterCursor);

      const res = await executeOemJsonRequest<{
        data?: SamsaraVehicleStatRow[];
        pagination?: SamsaraPagination;
      }>('Samsara', {
        method: 'GET',
        url: `${baseUrl}/fleet/vehicles/stats/feed?${qs.toString()}`,
        headers: { Authorization: `Bearer ${token}` },
        ...this.clientOptions,
      });

      pagesFetched += 1;
      for (const row of res.data ?? []) {
        const reading = this.normalizeStatsRow(row, IngestProtocol.HTTP_POLL);
        if (reading) readings.push(reading);
      }

      const nextCursor = sanitizeSamsaraCursor(res.pagination?.endCursor, 'remote');
      const repeatedCursor = Boolean(nextCursor && nextCursor === afterCursor);
      if (nextCursor) {
        afterCursor = nextCursor;
      }
      // Honor hasNextPage even when `data` is empty (per Samsara feed pagination spec), but guard repeated cursor loops.
      if (!res.pagination?.hasNextPage || !nextCursor || repeatedCursor) {
        break;
      }
    }

    return {
      readings,
      nextCursor: {
        ...(afterCursor ? { endCursor: afterCursor } : {}),
        lastSyncAt: new Date().toISOString(),
      },
      pagesFetched,
    };
  }

  async pollDevices(context: PollAdapterContext): Promise<RawTelemetryReading[]> {
    const outcome = await this.pollDevicesWithCursor(context);
    return outcome.readings;
  }

  async checkAccountHealth(credentials: Record<string, unknown>): Promise<AdapterHealthCheckResult> {
    try {
      const normalized = this.normalizeCredentials(credentials);
      const baseUrl = this.resolveBaseUrl(normalized);
      const token = normalized['apiToken']!;
      await executeOemJsonRequest('Samsara', {
        method: 'GET',
        url: `${baseUrl}/fleet/vehicles?limit=1`,
        headers: { Authorization: `Bearer ${token}` },
        ...this.clientOptions,
        maxRetries: 1,
      });
      return {
        healthy: true,
        detail: 'Samsara API v2 authentication and /fleet/vehicles connectivity verified.',
      };
    } catch (error) {
      return {
        healthy: false,
        detail: error instanceof Error ? error.message : 'Samsara API connectivity check failed.',
      };
    }
  }
}
