import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import {
  type GpsProviderCredentialFieldSchema,
  type GpsProviderDeviceRecord,
  type GpsProviderWebhookSpec,
  type HardwareVerificationStatus,
  IngestProtocol,
  TelemetryDataSource,
  type TelemetrySensorValue,
  validateProviderCredentialValues,
} from '@fleetos/shared-types';

export const WEBHOOK_REPLAY_WINDOW_MS = 5 * 60 * 1000;
export const WEBHOOK_MAX_FUTURE_SKEW_MS = 60 * 1000;
export const MAX_WEBHOOK_BATCH_ITEMS = 500;
export const MAX_TELEMETRY_SENSORS = 32;

export interface RawTelemetryReading {
  deviceIdentifier: string;
  latitude: number;
  longitude: number;
  speedKmh?: number;
  heading?: number | null;
  ignitionOn?: boolean | null;
  odometerKm?: number | null;
  accuracyMeters?: number | null;
  fuelLevelPct?: number | null;
  sensors?: Record<string, TelemetrySensorValue> | null;
  ingestProtocol?: IngestProtocol;
  recordedAt: string;
  dataSource: TelemetryDataSource;
  isSimulated: boolean;
}

export interface PollAdapterContext {
  organizationId: string;
  integrationConfigId: string;
  credentials: Record<string, unknown>;
  cursor?: Record<string, unknown> | null;
}

export interface AdapterHealthCheckResult {
  healthy: boolean;
  detail?: string;
  updatedCredentials?: Record<string, string>;
}

export interface ProviderCapabilitySummary {
  providerCode: string;
  supportsWebhook: boolean;
  supportsPolling: boolean;
  supportedProtocols: readonly IngestProtocol[];
  hardwareVerificationStatus: HardwareVerificationStatus;
  isSupported: boolean;
  providerDescription: string;
  credentialFields: readonly GpsProviderCredentialFieldSchema[];
  webhookSpec: GpsProviderWebhookSpec | null;
}

export interface WebhookRequestHeaders {
  fleetosSignature?: string;
  fleetosTimestamp?: string;
  fleetosNonce?: string;
  webhookSignature?: string;
  webhookTimestamp?: string;
  webhookId?: string;
  samsaraSignature?: string;
  samsaraTimestamp?: string;
  samsaraEventId?: string;
}

export interface VerifyWebhookInput {
  rawBody: Buffer;
  secret: string;
  headers: WebhookRequestHeaders;
  now?: Date;
}

export interface VerifiedWebhookMetadata {
  requestTimestamp: Date;
  replayKey: string;
}

export interface GpsProviderAdapter {
  readonly providerCode: string;
  readonly supportsWebhook: boolean;
  readonly supportsPolling: boolean;
  readonly supportedProtocols: readonly IngestProtocol[];
  readonly hardwareVerificationStatus: HardwareVerificationStatus;
  readonly providerDescription: string;
  readonly credentialFields: readonly GpsProviderCredentialFieldSchema[];
  readonly webhookSpec: GpsProviderWebhookSpec | null;
  validateCredentials(credentials: Record<string, unknown>): void;
  normalizeCredentials?(credentials: Record<string, unknown>): Record<string, string>;
  verifyWebhookRequest?(input: VerifyWebhookInput): VerifiedWebhookMetadata;
  normalizePayload(rawPayload: unknown): RawTelemetryReading[];
  listVehicles?(
    credentials: Record<string, unknown>,
  ): Promise<GpsProviderDeviceRecord[] | { devices: GpsProviderDeviceRecord[]; updatedCredentials?: Record<string, string> }>;
  pollDevices?(context: PollAdapterContext): Promise<RawTelemetryReading[]>;
  pollDevicesWithCursor?(context: PollAdapterContext): Promise<{
    readings: RawTelemetryReading[];
    nextCursor: Record<string, unknown>;
    pagesFetched: number;
    updatedCredentials?: Record<string, string>;
  }>;
  checkAccountHealth?(credentials: Record<string, unknown>): Promise<AdapterHealthCheckResult>;
  healthCheck?(): Promise<AdapterHealthCheckResult>;
}

/**
 * Parameterized credential validator shared across adapters so every provider
 * enforces strict schema keys, non-blank secrets, and length limits uniformly.
 */
export function validateAndNormalizeAdapterCredentials(
  adapter: Pick<GpsProviderAdapter, 'providerCode' | 'credentialFields'>,
  credentials: Record<string, unknown>,
): Record<string, string> {
  const result = validateProviderCredentialValues(
    adapter.providerCode,
    adapter.credentialFields,
    credentials,
    { allowLegacySimulatorModeFlag: adapter.providerCode === 'SIMULATOR' },
  );
  if (!result.valid) {
    throw new BadRequestException(
      result.message ?? `Invalid ${adapter.providerCode} credentials.`,
    );
  }
  return result.normalized;
}

function parseWebhookTimestamp(rawTimestamp: string | undefined, now: Date): Date {
  if (!rawTimestamp || rawTimestamp.trim().length === 0) {
    throw new UnauthorizedException('Missing webhook timestamp header.');
  }
  const trimmed = rawTimestamp.trim();
  let parsed: Date;

  if (/^\d{10}$/.test(trimmed)) {
    parsed = new Date(Number(trimmed) * 1000);
  } else if (/^\d{13}$/.test(trimmed)) {
    parsed = new Date(Number(trimmed));
  } else {
    parsed = new Date(trimmed);
  }

  if (Number.isNaN(parsed.getTime())) {
    throw new UnauthorizedException('Malformed webhook timestamp header.');
  }

  const ageMs = now.getTime() - parsed.getTime();
  if (ageMs > WEBHOOK_REPLAY_WINDOW_MS) {
    throw new UnauthorizedException('Webhook timestamp is outside the allowed replay window.');
  }
  if (-ageMs > WEBHOOK_MAX_FUTURE_SKEW_MS) {
    throw new UnauthorizedException('Webhook timestamp exceeds allowed clock skew.');
  }

  return parsed;
}

function verifyHexHmacSha256(
  secret: string,
  signedBytes: Buffer,
  providedHexRaw: string,
): string {
  const normalizedHex = providedHexRaw.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(normalizedHex)) {
    throw new UnauthorizedException('Malformed webhook HMAC-SHA256 digest.');
  }

  const expectedDigest = createHmac('sha256', secret).update(signedBytes).digest();
  const providedDigest = Buffer.from(normalizedHex, 'hex');

  if (
    expectedDigest.length !== providedDigest.length ||
    !timingSafeEqual(expectedDigest, providedDigest)
  ) {
    throw new UnauthorizedException('Invalid webhook HMAC signature.');
  }

  return normalizedHex;
}

function computeReplayKey(
  nonce: string | undefined,
  rawTimestamp: string,
  rawBody: Buffer,
  verifiedDigestHex: string,
): string {
  if (nonce !== undefined) {
    const trimmed = nonce.trim();
    if (trimmed.length < 8 || trimmed.length > 128 || !/^[A-Za-z0-9._-]+$/.test(trimmed)) {
      throw new UnauthorizedException('Malformed webhook replay nonce header.');
    }
    return createHash('sha256').update(`nonce:${trimmed}`, 'utf8').digest('hex');
  }

  const bodySha256 = createHash('sha256').update(rawBody).digest('hex');
  return createHash('sha256')
    .update(`req:${rawTimestamp}:${bodySha256}:${verifiedDigestHex}`, 'utf8')
    .digest('hex');
}

function parseFiniteNumberStrict(value: unknown, fieldName: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  throw new BadRequestException(`Telemetry field "${fieldName}" must be a finite number.`);
}

function parseOptionalFiniteNumberStrict(value: unknown, fieldName: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  throw new BadRequestException(`Telemetry field "${fieldName}" must be a finite number when provided.`);
}

function assertNonEmptyBatch(items: unknown[]): void {
  if (items.length === 0) {
    throw new BadRequestException('Telemetry batch cannot be empty.');
  }
  if (items.length > MAX_WEBHOOK_BATCH_ITEMS) {
    throw new BadRequestException(`Telemetry batch exceeds maximum of ${MAX_WEBHOOK_BATCH_ITEMS} items.`);
  }
}

export function sanitizeSensorsPayload(
  rawSensors: unknown,
): Record<string, TelemetrySensorValue> | null {
  if (rawSensors === undefined || rawSensors === null) return null;
  if (typeof rawSensors !== 'object' || Array.isArray(rawSensors)) {
    throw new BadRequestException('Telemetry field "sensors" must be a JSON object when provided.');
  }

  const entries = Object.entries(rawSensors as Record<string, unknown>);
  if (entries.length > MAX_TELEMETRY_SENSORS) {
    throw new BadRequestException(`Telemetry sensors exceed maximum of ${MAX_TELEMETRY_SENSORS} keys.`);
  }

  const clean: Record<string, TelemetrySensorValue> = {};
  for (const [key, value] of entries) {
    const trimmedKey = key.trim();
    if (trimmedKey.length === 0 || trimmedKey.length > 64) {
      throw new BadRequestException('Telemetry sensor key must be 1..64 characters.');
    }
    if (
      value === null ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      clean[trimmedKey] = value;
      continue;
    }
    if (typeof value === 'string') {
      if (value.length > 256) {
        throw new BadRequestException(`Telemetry sensor "${trimmedKey}" string exceeds 256 characters.`);
      }
      clean[trimmedKey] = value;
      continue;
    }
    throw new BadRequestException(
      `Telemetry sensor "${trimmedKey}" must be a primitive string, finite number, boolean, or null.`,
    );
  }

  return Object.keys(clean).length > 0 ? clean : null;
}

export class SimulatorGpsAdapter implements GpsProviderAdapter {
  readonly providerCode = 'SIMULATOR';
  readonly supportsWebhook = false;
  readonly supportsPolling = false;
  readonly supportedProtocols = [IngestProtocol.SIMULATOR] as const;
  readonly hardwareVerificationStatus = 'VERIFIED' as const;
  readonly providerDescription =
    'Development & staging synthetic GPS generator (tags telemetry isSimulated=true; never real production hardware).';
  readonly credentialFields: readonly GpsProviderCredentialFieldSchema[] = [];
  readonly webhookSpec = null;

  validateCredentials(credentials: Record<string, unknown>): void {
    validateAndNormalizeAdapterCredentials(this, credentials);
  }

  normalizeCredentials(credentials: Record<string, unknown>): Record<string, string> {
    return validateAndNormalizeAdapterCredentials(this, credentials);
  }

  normalizePayload(rawPayload: unknown): RawTelemetryReading[] {
    const items = Array.isArray(rawPayload) ? rawPayload : [rawPayload];
    assertNonEmptyBatch(items);

    return items.map((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw new BadRequestException('Invalid simulator payload item.');
      }
      const record = item as Record<string, unknown>;
      const deviceIdentifier = record['deviceIdentifier'];
      if (typeof deviceIdentifier !== 'string' || deviceIdentifier.trim().length === 0) {
        throw new BadRequestException('Telemetry field "deviceIdentifier" must be a non-empty string.');
      }

      return {
        deviceIdentifier: deviceIdentifier.trim(),
        latitude: parseFiniteNumberStrict(record['latitude'], 'latitude'),
        longitude: parseFiniteNumberStrict(record['longitude'], 'longitude'),
        speedKmh: parseOptionalFiniteNumberStrict(record['speedKmh'], 'speedKmh') ?? 0,
        heading: parseOptionalFiniteNumberStrict(record['heading'], 'heading'),
        ignitionOn: typeof record['ignitionOn'] === 'boolean' ? record['ignitionOn'] : null,
        odometerKm: parseOptionalFiniteNumberStrict(record['odometerKm'], 'odometerKm'),
        accuracyMeters: parseOptionalFiniteNumberStrict(record['accuracyMeters'], 'accuracyMeters') ?? 5,
        fuelLevelPct: parseOptionalFiniteNumberStrict(record['fuelLevelPct'] ?? record['fuelLevel'], 'fuelLevelPct'),
        sensors: sanitizeSensorsPayload(record['sensors']),
        ingestProtocol: IngestProtocol.SIMULATOR,
        recordedAt:
          typeof record['recordedAt'] === 'string' && record['recordedAt'].trim().length > 0
            ? record['recordedAt']
            : new Date().toISOString(),
        dataSource: TelemetryDataSource.SIMULATOR,
        isSimulated: true,
      };
    });
  }
}

export class GenericWebhookGpsAdapter implements GpsProviderAdapter {
  readonly providerCode = 'GENERIC_WEBHOOK';
  readonly supportsWebhook = true;
  readonly supportsPolling = false;
  readonly supportedProtocols = [IngestProtocol.WEBHOOK] as const;
  readonly hardwareVerificationStatus = 'GENERIC_CONTRACT' as const;
  readonly providerDescription =
    'Canonical FleetOS signed JSON webhook ingestion using x-fleetos-timestamp + x-fleetos-signature.';
  readonly credentialFields: readonly GpsProviderCredentialFieldSchema[] = [
    {
      key: 'webhookSecret',
      label: 'FleetOS Webhook HMAC Secret',
      type: 'secret',
      required: true,
      minLength: 16,
      maxLength: 256,
      placeholder: 'Minimum 16-character shared HMAC secret',
      description:
        'Shared signing key used to verify x-fleetos-signature = sha256=HMAC-SHA256(secret, `${timestamp}.` + rawBodyBytes).',
      autoComplete: 'new-password',
    },
  ];
  readonly webhookSpec: GpsProviderWebhookSpec = {
    timestampHeader: 'x-fleetos-timestamp',
    signatureHeader: 'x-fleetos-signature',
    signatureFormat: 'sha256=<64-hex-HMAC-SHA256>',
    signingPayloadSpec: '${rawTimestamp}.<rawBodyBytes>',
    replayNonceHeader: 'x-fleetos-nonce',
    payloadShapeDescription:
      'Single JSON object or array (max 500 items, 256 KB) with deviceId/deviceIdentifier/imei, lat/latitude, lng/lon/longitude, and recordedAt/timestamp.',
  };

  validateCredentials(credentials: Record<string, unknown>): void {
    validateAndNormalizeAdapterCredentials(this, credentials);
  }

  normalizeCredentials(credentials: Record<string, unknown>): Record<string, string> {
    return validateAndNormalizeAdapterCredentials(this, credentials);
  }

  /**
   * Canonical GENERIC_WEBHOOK spec:
   * - Header x-fleetos-timestamp: Unix epoch seconds/ms or ISO-8601 UTC (must be within +/-5m / +60s skew)
   * - Header x-fleetos-signature: sha256=<HMAC-SHA256(secret, `${rawTimestamp}.` || rawBodyBytes)>
   * - Optional header x-fleetos-nonce: caller-supplied unique delivery ID
   */
  verifyWebhookRequest(input: VerifyWebhookInput): VerifiedWebhookMetadata {
    const now = input.now ?? new Date();
    const rawTimestamp = input.headers.fleetosTimestamp?.trim() ?? '';
    const requestTimestamp = parseWebhookTimestamp(rawTimestamp, now);

    const sigHeader = input.headers.fleetosSignature?.trim();
    if (!sigHeader || !/^sha256=/i.test(sigHeader)) {
      throw new UnauthorizedException('Missing or invalid x-fleetos-signature header.');
    }

    const providedHex = sigHeader.slice('sha256='.length).trim();
    const signedBytes = Buffer.concat([Buffer.from(`${rawTimestamp}.`, 'utf8'), input.rawBody]);
    const verifiedHex = verifyHexHmacSha256(input.secret, signedBytes, providedHex);
    const replayKey = computeReplayKey(
      input.headers.fleetosNonce,
      rawTimestamp,
      input.rawBody,
      verifiedHex,
    );

    return { requestTimestamp, replayKey };
  }

  normalizePayload(rawPayload: unknown): RawTelemetryReading[] {
    if (rawPayload === null || typeof rawPayload !== 'object') {
      throw new BadRequestException('Webhook telemetry payload must be a JSON object or array.');
    }
    const items = Array.isArray(rawPayload) ? rawPayload : [rawPayload];
    assertNonEmptyBatch(items);

    return items.map((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw new BadRequestException('Invalid webhook telemetry item.');
      }
      const record = item as Record<string, unknown>;
      const rawDevice = record['deviceId'] ?? record['deviceIdentifier'] ?? record['imei'];
      if (typeof rawDevice !== 'string' || rawDevice.trim().length === 0) {
        throw new BadRequestException('Webhook telemetry item requires deviceIdentifier/deviceId/imei.');
      }

      const rawRecordedAt = record['recordedAt'] ?? record['timestamp'];
      if (typeof rawRecordedAt !== 'string' || rawRecordedAt.trim().length === 0) {
        throw new BadRequestException('Webhook telemetry item requires recordedAt or timestamp string.');
      }

      return {
        deviceIdentifier: rawDevice.trim(),
        latitude: parseFiniteNumberStrict(record['lat'] ?? record['latitude'], 'latitude'),
        longitude: parseFiniteNumberStrict(record['lng'] ?? record['lon'] ?? record['longitude'], 'longitude'),
        speedKmh: parseOptionalFiniteNumberStrict(record['speedKmh'] ?? record['speed'], 'speedKmh') ?? 0,
        heading: parseOptionalFiniteNumberStrict(record['heading'], 'heading'),
        ignitionOn: typeof record['ignitionOn'] === 'boolean' ? record['ignitionOn'] : null,
        odometerKm: parseOptionalFiniteNumberStrict(record['odometerKm'], 'odometerKm'),
        accuracyMeters: parseOptionalFiniteNumberStrict(record['accuracyMeters'], 'accuracyMeters'),
        fuelLevelPct: parseOptionalFiniteNumberStrict(record['fuelLevelPct'] ?? record['fuelLevel'], 'fuelLevelPct'),
        sensors: sanitizeSensorsPayload(record['sensors']),
        ingestProtocol: IngestProtocol.WEBHOOK,
        recordedAt: rawRecordedAt.trim(),
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
      };
    });
  }
}

export class ThirdPartyWebhookGpsAdapter implements GpsProviderAdapter {
  readonly providerCode = 'THIRD_PARTY_WEBHOOK';
  readonly supportsWebhook = true;
  readonly supportsPolling = false;
  readonly supportedProtocols = [IngestProtocol.WEBHOOK] as const;
  readonly hardwareVerificationStatus = 'GENERIC_CONTRACT' as const;
  readonly providerDescription =
    'Provider-signed telematics gateway webhook adapter using x-webhook-timestamp + x-webhook-signature (supports events/records envelopes).';
  readonly credentialFields: readonly GpsProviderCredentialFieldSchema[] = [
    {
      key: 'webhookSecret',
      label: 'Third-Party Webhook Signing Secret',
      type: 'secret',
      required: true,
      minLength: 16,
      maxLength: 256,
      placeholder: 'Minimum 16-character vendor signing secret',
      description:
        'Signing key used to verify x-webhook-signature (v1=<hex> or sha256=<hex>) over v1:${timestamp}: + rawBodyBytes.',
      autoComplete: 'new-password',
    },
  ];
  readonly webhookSpec: GpsProviderWebhookSpec = {
    timestampHeader: 'x-webhook-timestamp',
    signatureHeader: 'x-webhook-signature',
    signatureFormat: 'v1=<64-hex-HMAC-SHA256> or sha256=<64-hex-HMAC-SHA256>',
    signingPayloadSpec: 'v1:${rawTimestamp}:<rawBodyBytes>',
    replayNonceHeader: 'x-webhook-id',
    payloadShapeDescription:
      'JSON array, object, or { events: [...] } / { records: [...] } envelope (max 500 items, 256 KB) with deviceId/deviceIdentifier/unitId and eventTime/recordedAt/timestamp.',
  };

  validateCredentials(credentials: Record<string, unknown>): void {
    validateAndNormalizeAdapterCredentials(this, credentials);
  }

  normalizeCredentials(credentials: Record<string, unknown>): Record<string, string> {
    return validateAndNormalizeAdapterCredentials(this, credentials);
  }

  /**
   * Provider-specific HMAC-SHA256 spec (`v1:<timestamp>:<rawBodyBytes>`):
   * - Header x-webhook-timestamp: Unix epoch or ISO-8601 UTC
   * - Header x-webhook-signature: v1=<hex> or sha256=<hex>
   * - Optional header x-webhook-id: vendor delivery ID for replay tracking
   */
  verifyWebhookRequest(input: VerifyWebhookInput): VerifiedWebhookMetadata {
    const now = input.now ?? new Date();
    const rawTimestamp = (input.headers.webhookTimestamp ?? input.headers.fleetosTimestamp)?.trim() ?? '';
    const requestTimestamp = parseWebhookTimestamp(rawTimestamp, now);

    const sigHeader = (input.headers.webhookSignature ?? input.headers.fleetosSignature)?.trim();
    if (!sigHeader || !/^(v1|sha256)=/i.test(sigHeader)) {
      throw new UnauthorizedException('Missing or invalid x-webhook-signature header.');
    }

    const eqIdx = sigHeader.indexOf('=');
    const providedHex = sigHeader.slice(eqIdx + 1).trim();
    const signedBytes = Buffer.concat([Buffer.from(`v1:${rawTimestamp}:`, 'utf8'), input.rawBody]);
    const verifiedHex = verifyHexHmacSha256(input.secret, signedBytes, providedHex);
    const replayKey = computeReplayKey(
      input.headers.webhookId ?? input.headers.fleetosNonce,
      rawTimestamp,
      input.rawBody,
      verifiedHex,
    );

    return { requestTimestamp, replayKey };
  }

  normalizePayload(rawPayload: unknown): RawTelemetryReading[] {
    if (rawPayload === null || typeof rawPayload !== 'object') {
      throw new BadRequestException('Third-party webhook payload must be a JSON object or array.');
    }

    let items: unknown[];
    if (Array.isArray(rawPayload)) {
      items = rawPayload;
    } else {
      const envelope = rawPayload as Record<string, unknown>;
      if (Array.isArray(envelope['events'])) {
        items = envelope['events'];
      } else if (Array.isArray(envelope['records'])) {
        items = envelope['records'];
      } else {
        items = [envelope];
      }
    }

    assertNonEmptyBatch(items);

    return items.map((item) => {
      if (typeof item !== 'object' || item === null || Array.isArray(item)) {
        throw new BadRequestException('Invalid third-party webhook telemetry item.');
      }
      const record = item as Record<string, unknown>;
      const rawDevice = record['deviceId'] ?? record['deviceIdentifier'] ?? record['unitId'];
      if (typeof rawDevice !== 'string' || rawDevice.trim().length === 0) {
        throw new BadRequestException('Third-party telemetry item requires deviceId/deviceIdentifier/unitId.');
      }

      const rawTime = record['recordedAt'] ?? record['timestamp'] ?? record['eventTime'];
      if (typeof rawTime !== 'string' || rawTime.trim().length === 0) {
        throw new BadRequestException('Third-party telemetry item requires eventTime/recordedAt/timestamp.');
      }

      return {
        deviceIdentifier: rawDevice.trim(),
        latitude: parseFiniteNumberStrict(record['latitude'] ?? record['lat'], 'latitude'),
        longitude: parseFiniteNumberStrict(record['longitude'] ?? record['lng'] ?? record['lon'], 'longitude'),
        speedKmh: parseOptionalFiniteNumberStrict(record['speedKmh'] ?? record['speed'], 'speedKmh') ?? 0,
        heading: parseOptionalFiniteNumberStrict(record['heading'] ?? record['course'], 'heading'),
        ignitionOn: typeof record['ignitionOn'] === 'boolean' ? record['ignitionOn'] : null,
        odometerKm: parseOptionalFiniteNumberStrict(record['odometerKm'], 'odometerKm'),
        accuracyMeters: parseOptionalFiniteNumberStrict(record['accuracyMeters'], 'accuracyMeters'),
        fuelLevelPct: parseOptionalFiniteNumberStrict(record['fuelLevelPct'] ?? record['fuelLevel'], 'fuelLevelPct'),
        sensors: sanitizeSensorsPayload(record['sensors']),
        ingestProtocol: IngestProtocol.WEBHOOK,
        recordedAt: rawTime.trim(),
        dataSource: TelemetryDataSource.THIRD_PARTY_HARDWARE,
        isSimulated: false,
      };
    });
  }
}

export class GpsAdapterRegistry {
  private readonly adapters = new Map<string, GpsProviderAdapter>();

  constructor() {
    this.register(new SimulatorGpsAdapter());
    this.register(new GenericWebhookGpsAdapter());
    this.register(new ThirdPartyWebhookGpsAdapter());
  }

  register(adapter: GpsProviderAdapter): void {
    this.adapters.set(adapter.providerCode, adapter);
  }

  get(providerCode: string): GpsProviderAdapter {
    const adapter = this.adapters.get(providerCode);
    if (!adapter) {
      throw new BadRequestException(`Unsupported GPS provider adapter: ${providerCode}`);
    }
    return adapter;
  }

  find(providerCode: string): GpsProviderAdapter | undefined {
    return this.adapters.get(providerCode);
  }

  listCapabilities(): ProviderCapabilitySummary[] {
    return Array.from(this.adapters.values()).map((adapter) => ({
      providerCode: adapter.providerCode,
      supportsWebhook: adapter.supportsWebhook,
      supportsPolling: adapter.supportsPolling,
      supportedProtocols: adapter.supportedProtocols,
      hardwareVerificationStatus: adapter.hardwareVerificationStatus,
      isSupported: adapter.hardwareVerificationStatus !== 'PENDING_HARDWARE_SPEC',
      providerDescription: adapter.providerDescription,
      credentialFields: adapter.credentialFields,
      webhookSpec: adapter.webhookSpec,
    }));
  }
}
