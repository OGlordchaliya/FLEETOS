import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { IngestProtocol, TelemetryDataSource } from '@fleetos/shared-types';
import { MAX_WEBHOOK_BATCH_ITEMS, type RawTelemetryReading } from './gps-provider-adapter.interface';

export type ProtocolTransport = 'TCP' | 'UDP' | 'HTTP_WEBHOOK' | 'MQTT' | 'OEM_CLOUD_API';

export interface ProtocolPacketFrame {
  transport: ProtocolTransport;
  rawPayload: Buffer;
  receivedAt: Date;
  remoteAddress?: string;
  topic?: string;
  /** Optional authenticated device identity supplied by transport TLS/HMAC/token layer. */
  authenticatedDeviceIdentifier?: string;
  /** Caller-supplied session/connection ID for reconnect correlation. */
  connectionId?: string;
}

export interface RegisteredProtocolDevice {
  id: string;
  organizationId: string;
  integrationConfigId: string;
  deviceIdentifier: string;
  vehicleId: string | null;
  status: 'ACTIVE' | 'DISABLED';
  allowedProtocols: readonly ProtocolTransport[];
}

export interface ProtocolDecodeResult {
  readings: RawTelemetryReading[];
  packetFingerprint: string;
  rejectedReasons: string[];
}

export interface GpsProtocolDecoderAdapter {
  readonly adapterCode: string;
  readonly transport: ProtocolTransport;
  readonly isImplemented: boolean;
  readonly blockedReason: string | null;
  readonly requiredExternalSpec: string | null;
  decodePacket(frame: ProtocolPacketFrame): ProtocolDecodeResult;
}

export const PROTOCOL_MAX_PACKET_BYTES = 256 * 1024;
export const PROTOCOL_MAX_PAST_SKEW_MS = 24 * 60 * 60 * 1000;
export const PROTOCOL_MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
export const PROTOCOL_DEDUP_MAX_ENTRIES = 5_000;

function isValidIsoTimestamp(raw: string, now: Date): boolean {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return false;
  const delta = parsed.getTime() - now.getTime();
  if (delta > PROTOCOL_MAX_FUTURE_SKEW_MS) return false;
  if (-delta > PROTOCOL_MAX_PAST_SKEW_MS) return false;
  return true;
}

function isValidCoordinate(lat: unknown, lng: unknown): lat is number & typeof lng {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180
  );
}

/**
 * Bounded LRU packet deduplication store keyed by tenant + device + fingerprint.
 * Prevents duplicate packet storms without unbounded memory growth.
 */
export class BoundedPacketDeduplicator {
  private readonly seen = new Map<string, number>();

  constructor(private readonly maxEntries = PROTOCOL_DEDUP_MAX_ENTRIES) {}

  private buildKey(organizationId: string, deviceIdentifier: string, fingerprint: string): string {
    return `${organizationId}:${deviceIdentifier}:${fingerprint}`;
  }

  has(organizationId: string, deviceIdentifier: string, fingerprint: string): boolean {
    const key = this.buildKey(organizationId, deviceIdentifier, fingerprint);
    const existing = this.seen.get(key);
    if (existing !== undefined) {
      this.seen.delete(key);
      this.seen.set(key, existing);
      return true;
    }
    return false;
  }

  mark(organizationId: string, deviceIdentifier: string, fingerprint: string, nowMs = Date.now()): void {
    const key = this.buildKey(organizationId, deviceIdentifier, fingerprint);
    if (this.seen.has(key)) {
      this.seen.delete(key);
    } else if (this.seen.size >= this.maxEntries) {
      const oldestKey = this.seen.keys().next().value;
      if (oldestKey !== undefined) {
        this.seen.delete(oldestKey);
      }
    }
    this.seen.set(key, nowMs);
  }

  isDuplicateAndMark(organizationId: string, deviceIdentifier: string, fingerprint: string, nowMs = Date.now()): boolean {
    if (this.has(organizationId, deviceIdentifier, fingerprint)) {
      return true;
    }
    this.mark(organizationId, deviceIdentifier, fingerprint, nowMs);
    return false;
  }

  size(): number {
    return this.seen.size;
  }

  clear(): void {
    this.seen.clear();
  }
}

/**
 * Authorizes a decoded telemetry reading against a registered tenant device record.
 * Strictly blocks unknown devices, disabled devices, wrong transport, and cross-tenant spoofing.
 */
export function authorizeProtocolDevice(
  device: RegisteredProtocolDevice | null | undefined,
  expectedOrganizationId: string,
  transport: ProtocolTransport,
  readingDeviceIdentifier: string,
  authenticatedDeviceIdentifier?: string,
): RegisteredProtocolDevice {
  if (!device) {
    throw new UnauthorizedException(`Unknown GPS device identifier: ${readingDeviceIdentifier}`);
  }
  if (device.organizationId !== expectedOrganizationId) {
    throw new ForbiddenException('Cross-tenant GPS device access rejected.');
  }
  if (device.status !== 'ACTIVE') {
    throw new UnauthorizedException(`GPS device ${device.deviceIdentifier} is disabled.`);
  }
  if (!device.allowedProtocols.includes(transport)) {
    throw new ForbiddenException(
      `Transport ${transport} is not authorized for GPS device ${device.deviceIdentifier}.`,
    );
  }
  if (
    authenticatedDeviceIdentifier !== undefined &&
    authenticatedDeviceIdentifier !== device.deviceIdentifier
  ) {
    throw new ForbiddenException(
      'Authenticated transport device identity does not match telemetry payload deviceIdentifier.',
    );
  }
  if (readingDeviceIdentifier !== device.deviceIdentifier) {
    throw new ForbiddenException('Payload deviceIdentifier mismatch.');
  }
  return device;
}

/**
 * Canonical FleetOS JSON protocol decoder (implemented for HTTP_WEBHOOK transport only).
 */
export class CanonicalJsonProtocolAdapter implements GpsProtocolDecoderAdapter {
  readonly adapterCode = 'CANONICAL_JSON_HTTP';
  readonly transport: ProtocolTransport = 'HTTP_WEBHOOK';
  readonly isImplemented = true;
  readonly blockedReason = null;
  readonly requiredExternalSpec = null;

  decodePacket(frame: ProtocolPacketFrame): ProtocolDecodeResult {
    if (frame.transport !== 'HTTP_WEBHOOK') {
      throw new BadRequestException(`Unsupported transport ${frame.transport} for ${this.adapterCode}.`);
    }
    if (!Buffer.isBuffer(frame.rawPayload) || frame.rawPayload.byteLength === 0) {
      throw new BadRequestException('Empty GPS protocol packet.');
    }
    if (frame.rawPayload.byteLength > PROTOCOL_MAX_PACKET_BYTES) {
      throw new BadRequestException(`Packet exceeds maximum size of ${PROTOCOL_MAX_PACKET_BYTES} bytes.`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(frame.rawPayload.toString('utf8'));
    } catch {
      throw new BadRequestException('Malformed JSON GPS protocol packet.');
    }

    const items = Array.isArray(parsed) ? parsed : [parsed];
    if (items.length === 0 || items.length > MAX_WEBHOOK_BATCH_ITEMS) {
      throw new BadRequestException(`Packet batch size must be between 1 and ${MAX_WEBHOOK_BATCH_ITEMS}.`);
    }

    const readings: RawTelemetryReading[] = [];
    const rejectedReasons: string[] = [];

    for (const rawItem of items) {
      if (rawItem === null || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        rejectedReasons.push('non_object_item');
        continue;
      }
      const record = rawItem as Record<string, unknown>;
      const deviceIdentifier = typeof record['deviceIdentifier'] === 'string'
        ? record['deviceIdentifier'].trim()
        : typeof record['deviceId'] === 'string'
          ? record['deviceId'].trim()
          : '';
      const recordedAt = typeof record['recordedAt'] === 'string' ? record['recordedAt'].trim() : '';
      const lat = record['latitude'] ?? record['lat'];
      const lng = record['longitude'] ?? record['lng'] ?? record['lon'];

      if (!deviceIdentifier || deviceIdentifier.length > 120) {
        rejectedReasons.push('missing_or_invalid_device_identifier');
        continue;
      }
      if (!isValidCoordinate(lat, lng)) {
        rejectedReasons.push('invalid_coordinates');
        continue;
      }
      if (!recordedAt || !isValidIsoTimestamp(recordedAt, frame.receivedAt)) {
        rejectedReasons.push('invalid_or_out_of_window_timestamp');
        continue;
      }

      const speedKmh = record['speedKmh'] ?? 0;
      if (typeof speedKmh !== 'number' || !Number.isFinite(speedKmh) || speedKmh < 0 || speedKmh > 400) {
        rejectedReasons.push('invalid_speed');
        continue;
      }

      readings.push({
        deviceIdentifier,
        latitude: lat as number,
        longitude: lng as number,
        speedKmh,
        heading: typeof record['heading'] === 'number' && Number.isFinite(record['heading']) ? record['heading'] : null,
        ignitionOn: typeof record['ignitionOn'] === 'boolean' ? record['ignitionOn'] : null,
        odometerKm: typeof record['odometerKm'] === 'number' && Number.isFinite(record['odometerKm']) ? record['odometerKm'] : null,
        accuracyMeters: typeof record['accuracyMeters'] === 'number' && Number.isFinite(record['accuracyMeters']) ? record['accuracyMeters'] : null,
        fuelLevelPct:
          typeof record['fuelLevelPct'] === 'number' &&
          Number.isFinite(record['fuelLevelPct']) &&
          record['fuelLevelPct'] >= 0 &&
          record['fuelLevelPct'] <= 100
            ? record['fuelLevelPct']
            : null,
        ingestProtocol: IngestProtocol.WEBHOOK,
        recordedAt,
        dataSource: TelemetryDataSource.THIRD_PARTY_HARDWARE,
        isSimulated: false,
      });
    }

    if (readings.length === 0) {
      throw new BadRequestException(
        `No valid telemetry readings decoded (${rejectedReasons.join(', ') || 'empty'}).`,
      );
    }

    const first = readings[0]!;
    const packetFingerprint = `${first.deviceIdentifier}:${first.recordedAt}:${first.latitude}:${first.longitude}:${readings.length}`;
    return { readings, packetFingerprint, rejectedReasons };
  }
}

/**
 * Explicit placeholder descriptor for protocols/OEMs blocked on external vendor docs,
 * hardware model specs, or sandbox credentials. Never emits fabricated telemetry.
 */
export class BlockedProtocolAdapter implements GpsProtocolDecoderAdapter {
  readonly isImplemented = false;

  constructor(
    readonly adapterCode: string,
    readonly transport: ProtocolTransport,
    readonly blockedReason: string,
    readonly requiredExternalSpec: string,
  ) {}

  decodePacket(): ProtocolDecodeResult {
    throw new BadRequestException(
      `Protocol adapter ${this.adapterCode} (${this.transport}) is NOT implemented and remains BLOCKED: ${this.blockedReason}`,
    );
  }
}

export class ProtocolAdapterRegistry {
  private readonly adapters = new Map<string, GpsProtocolDecoderAdapter>();

  constructor() {
    this.register(new CanonicalJsonProtocolAdapter());
    this.register(
      new BlockedProtocolAdapter(
        'SAMSARA',
        'OEM_CLOUD_API',
        'Official Samsara API credentials, webhook signature secret, and sandbox environment are not provisioned (D-04).',
        'Samsara API v2 vehicle stats/locations feed spec, cursor pagination contract, webhook HMAC spec, and sandbox token.',
      ),
    );
    this.register(
      new BlockedProtocolAdapter(
        'GEOTAB',
        'OEM_CLOUD_API',
        'Official MyGeotab API credentials and test database are not provisioned (D-05).',
        'MyGeotab Authenticate/GetFeed JSON-RPC version contract, database/session token policy, and sandbox account.',
      ),
    );
    this.register(
      new BlockedProtocolAdapter(
        'TELTONIKA_CODEC8',
        'TCP',
        'Physical GPS device manufacturer, exact model, firmware, and Codec 8/8E packet capture are not finalized (D-06).',
        'Exact device model, IMEI handshake framing, Codec 8/8E IO element mapping, CRC-16 validation rules, and bench packet dump.',
      ),
    );
    this.register(
      new BlockedProtocolAdapter(
        'UDP_TRACKER_BINARY',
        'UDP',
        'Binary UDP tracker manufacturer/protocol documentation is not finalized (D-06).',
        'Manufacturer UDP binary framing specification, ACK semantics, device authentication mechanism, and packet captures.',
      ),
    );
    this.register(
      new BlockedProtocolAdapter(
        'MQTT_GENERIC',
        'MQTT',
        'MQTT broker deployment, mTLS client certificate CA, and vendor payload schema are not finalized (D-06).',
        'MQTT broker URI, ACL topic scheme (org/device isolation), mTLS cert policy, and vendor topic JSON/Protobuf schema.',
      ),
    );
    this.register(
      new BlockedProtocolAdapter(
        'GT06',
        'TCP',
        'GT06 clone variants differ across manufacturers (checksum/header/command bytes); exact hardware model and packet capture required (D-06).',
        'Exact GT06 device manufacturer, firmware version, protocol variant spec, IMEI login frame, and bench packet captures.',
      ),
    );
  }

  register(adapter: GpsProtocolDecoderAdapter): void {
    this.adapters.set(adapter.adapterCode, adapter);
  }

  get(adapterCode: string): GpsProtocolDecoderAdapter {
    const found = this.adapters.get(adapterCode.trim().toUpperCase());
    if (!found) {
      throw new BadRequestException(`Unknown GPS protocol adapter: ${adapterCode}`);
    }
    return found;
  }

  listCapabilities() {
    return Array.from(this.adapters.values()).map((a) => ({
      adapterCode: a.adapterCode,
      transport: a.transport,
      isImplemented: a.isImplemented,
      blockedReason: a.blockedReason,
      requiredExternalSpec: a.requiredExternalSpec,
    }));
  }
}
