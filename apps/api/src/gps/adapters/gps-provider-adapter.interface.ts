import { BadRequestException } from '@nestjs/common';
import { TelemetryDataSource } from '@fleetos/shared-types';

export interface RawTelemetryReading {
  deviceIdentifier: string;
  latitude: number;
  longitude: number;
  speedKmh?: number;
  heading?: number | null;
  ignitionOn?: boolean | null;
  odometerKm?: number | null;
  accuracyMeters?: number | null;
  recordedAt: string;
  dataSource: TelemetryDataSource;
  isSimulated: boolean;
}

export interface GpsProviderAdapter {
  readonly providerCode: string;
  validateCredentials(credentials: Record<string, unknown>): void;
  normalizePayload(rawPayload: unknown): RawTelemetryReading[];
}

export class SimulatorGpsAdapter implements GpsProviderAdapter {
  readonly providerCode = 'SIMULATOR';

  validateCredentials(_credentials: Record<string, unknown>): void {
    // Simulator requires no external hardware credentials.
  }

  normalizePayload(rawPayload: unknown): RawTelemetryReading[] {
    const items = Array.isArray(rawPayload) ? rawPayload : [rawPayload];
    return items.map((item) => {
      if (typeof item !== 'object' || item === null) {
        throw new BadRequestException('Invalid simulator payload item.');
      }
      const record = item as Record<string, unknown>;
      return {
        deviceIdentifier: String(record['deviceIdentifier'] ?? ''),
        latitude: Number(record['latitude']),
        longitude: Number(record['longitude']),
        speedKmh: record['speedKmh'] !== undefined ? Number(record['speedKmh']) : 0,
        heading: record['heading'] !== undefined && record['heading'] !== null ? Number(record['heading']) : null,
        ignitionOn: typeof record['ignitionOn'] === 'boolean' ? record['ignitionOn'] : null,
        odometerKm: record['odometerKm'] !== undefined && record['odometerKm'] !== null ? Number(record['odometerKm']) : null,
        accuracyMeters: record['accuracyMeters'] !== undefined && record['accuracyMeters'] !== null ? Number(record['accuracyMeters']) : 5,
        recordedAt: typeof record['recordedAt'] === 'string' ? record['recordedAt'] : new Date().toISOString(),
        dataSource: TelemetryDataSource.SIMULATOR,
        isSimulated: true,
      };
    });
  }
}

export class GenericWebhookGpsAdapter implements GpsProviderAdapter {
  readonly providerCode = 'GENERIC_WEBHOOK';

  validateCredentials(credentials: Record<string, unknown>): void {
    const secret = credentials['webhookSecret'];
    if (typeof secret !== 'string' || secret.trim().length < 16) {
      throw new BadRequestException(
        'GENERIC_WEBHOOK requires a webhookSecret string of at least 16 characters.',
      );
    }
  }

  normalizePayload(rawPayload: unknown): RawTelemetryReading[] {
    const items = Array.isArray(rawPayload) ? rawPayload : [rawPayload];
    return items.map((item) => {
      if (typeof item !== 'object' || item === null) {
        throw new BadRequestException('Invalid webhook telemetry item.');
      }
      const record = item as Record<string, unknown>;
      return {
        deviceIdentifier: String(record['deviceId'] ?? record['deviceIdentifier'] ?? record['imei'] ?? ''),
        latitude: Number(record['lat'] ?? record['latitude']),
        longitude: Number(record['lng'] ?? record['lon'] ?? record['longitude']),
        speedKmh: record['speedKmh'] !== undefined ? Number(record['speedKmh']) : Number(record['speed'] ?? 0),
        heading: record['heading'] !== undefined && record['heading'] !== null ? Number(record['heading']) : null,
        ignitionOn: typeof record['ignitionOn'] === 'boolean' ? record['ignitionOn'] : null,
        odometerKm: record['odometerKm'] !== undefined && record['odometerKm'] !== null ? Number(record['odometerKm']) : null,
        accuracyMeters: record['accuracyMeters'] !== undefined && record['accuracyMeters'] !== null ? Number(record['accuracyMeters']) : null,
        recordedAt: typeof record['recordedAt'] === 'string'
          ? record['recordedAt']
          : typeof record['timestamp'] === 'string'
            ? record['timestamp']
            : new Date().toISOString(),
        dataSource: TelemetryDataSource.WEBHOOK,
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
}
