/**
 * Shared domain enums, security contracts, and telemetry models across FleetOS Web, API, and Mobile.
 */

export * from './security.js';
export * from './api.js';
export * from './fleet.js';
export * from './telemetry.js';
export * from './analytics.js';
export * from './imports.js';
export * from './completeness.js';

export enum PlanTier {
  FREE_TRIAL = 'FREE_TRIAL',
  STARTER = 'STARTER',
  PROFESSIONAL = 'PROFESSIONAL',
  ENTERPRISE = 'ENTERPRISE',
}

export enum DataOrigin {
  DEVELOPMENT = 'DEVELOPMENT',
  DEMONSTRATION = 'DEMONSTRATION',
  PRODUCTION = 'PRODUCTION',
}

export enum LocationClassification {
  LIVE = 'LIVE',
  LAST_KNOWN = 'LAST_KNOWN',
  STALE = 'STALE',
  OFFLINE = 'OFFLINE',
  UNAVAILABLE = 'UNAVAILABLE',
  NOT_CONFIGURED = 'NOT_CONFIGURED',
}

export enum VehicleStatus {
  ACTIVE = 'ACTIVE',
  INACTIVE = 'INACTIVE',
  MOVING = 'MOVING',
  STOPPED = 'STOPPED',
  MAINTENANCE = 'MAINTENANCE',
  ARCHIVED = 'ARCHIVED',
}

export enum TelemetryDataSource {
  SIMULATOR = 'SIMULATOR',
  OEM_API = 'OEM_API',
  THIRD_PARTY_HARDWARE = 'THIRD_PARTY_HARDWARE',
  WEBHOOK = 'WEBHOOK',
}

export enum IngestProtocol {
  SIMULATOR = 'SIMULATOR',
  WEBHOOK = 'WEBHOOK',
  HTTP_POLL = 'HTTP_POLL',
  TCP_GATEWAY = 'TCP_GATEWAY',
  UDP_GATEWAY = 'UDP_GATEWAY',
  MQTT_GATEWAY = 'MQTT_GATEWAY',
}

export enum DeviceConnectionStatus {
  ONLINE = 'ONLINE',
  STALE = 'STALE',
  OFFLINE = 'OFFLINE',
  UNCONFIGURED = 'UNCONFIGURED',
}

export type TelemetrySensorValue = string | number | boolean | null;

export interface NormalizedTelemetry {
  organizationId?: string;
  vehicleId: string;
  deviceId: string;
  deviceIdentifier: string;
  latitude: number;
  longitude: number;
  speedKmh: number;
  heading: number | null;
  ignitionOn: boolean | null;
  odometerKm: number | null;
  accuracyMeters: number | null;
  fuelLevelPct?: number | null;
  sensors?: Record<string, TelemetrySensorValue> | null;
  ingestProtocol?: IngestProtocol | null;
  recordedAt: string;
  receivedAt?: string | null;
  dataSource: TelemetryDataSource;
  isSimulated: boolean;
  connectionStatus: DeviceConnectionStatus;
}
