/**
 * Shared domain enums and telemetry contracts across FleetOS Web, API, and Mobile.
 */

export enum Role {
  PLATFORM_SUPER_ADMIN = 'PLATFORM_SUPER_ADMIN',
  ORG_OWNER = 'ORG_OWNER',
  ORG_ADMIN = 'ORG_ADMIN',
  FLEET_MANAGER = 'FLEET_MANAGER',
  OPERATIONS_MANAGER = 'OPERATIONS_MANAGER',
  MAINTENANCE_MANAGER = 'MAINTENANCE_MANAGER',
  DRIVER = 'DRIVER',
  READ_ONLY = 'READ_ONLY',
}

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
