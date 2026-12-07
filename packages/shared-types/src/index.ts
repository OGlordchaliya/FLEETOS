/**
 * Shared domain enums, security contracts, and telemetry models across FleetOS Web, API, and Mobile.
 */

export * from './security.js';
export * from './api.js';
export * from './fleet.js';
export * from './telemetry.js';
export * from './analytics.js';

export enum PlanTier {
  FREE_TRIAL = 'FREE_TRIAL',
  STARTER = 'STARTER',
  PROFESSIONAL = 'PROFESSIONAL',
  ENTERPRISE = 'ENTERPRISE',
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

export enum DeviceConnectionStatus {
  ONLINE = 'ONLINE',
  STALE = 'STALE',
  OFFLINE = 'OFFLINE',
  UNCONFIGURED = 'UNCONFIGURED',
}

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
  recordedAt: string;
  dataSource: TelemetryDataSource;
  isSimulated: boolean;
  connectionStatus: DeviceConnectionStatus;
}
