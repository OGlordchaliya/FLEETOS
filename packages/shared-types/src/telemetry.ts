/**
 * Provider-independent GPS telemetry, onboarding, and geofencing contracts.
 */

import type {
  DeviceConnectionStatus,
  IngestProtocol,
  NormalizedTelemetry,
  TelemetryDataSource,
} from './index.js';

export type HardwareVerificationStatus =
  | 'VERIFIED'
  | 'GENERIC_CONTRACT'
  | 'PENDING_HARDWARE_SPEC';

export enum DeadLetterStatus {
  PENDING = 'PENDING',
  REQUEUED = 'REQUEUED',
  DISCARDED = 'DISCARDED',
}

export enum GpsIntegrationMode {
  SIMULATOR = 'SIMULATOR',
  GENERIC_WEBHOOK = 'GENERIC_WEBHOOK',
  OEM_TELEMATICS = 'OEM_TELEMATICS',
  THIRD_PARTY_HARDWARE = 'THIRD_PARTY_HARDWARE',
}

export enum HardwareOwnershipMode {
  CUSTOMER_OWNED = 'CUSTOMER_OWNED',
  FLEETOS_MANAGED = 'FLEETOS_MANAGED',
  HYBRID = 'HYBRID',
}

export enum GeofenceZoneType {
  DEPOT = 'DEPOT',
  CUSTOMER = 'CUSTOMER',
  RESTRICTED = 'RESTRICTED',
  TRANSIT = 'TRANSIT',
  OTHER = 'OTHER',
}

export enum GeofenceShapeType {
  CIRCLE = 'CIRCLE',
  POLYGON = 'POLYGON',
}

export enum GeofenceEventType {
  ENTER = 'ENTER',
  EXIT = 'EXIT',
  UNEXPECTED_ACTIVITY = 'UNEXPECTED_ACTIVITY',
}

export interface GpsProviderCatalogView {
  id: string;
  code: string;
  name: string;
  integrationMode: GpsIntegrationMode;
  requiresApproval: boolean;
  isActive: boolean;
  supportedProtocols?: IngestProtocol[];
  hardwareVerificationStatus?: HardwareVerificationStatus;
}

export interface TelemetryDeadLetterView {
  id: string;
  organizationId: string;
  integrationConfigId: string | null;
  jobId: string;
  queueName: string;
  ingestProtocol: string;
  errorMessage: string;
  attemptsMade: number;
  status: DeadLetterStatus;
  requeuedAt: string | null;
  createdAt: string;
}

export interface IntegrationConfigView {
  id: string;
  organizationId: string;
  providerCode: string;
  providerName: string;
  name: string;
  ownershipMode: HardwareOwnershipMode;
  status: string;
  lastSyncedAt: string | null;
  createdAt: string;
}

export interface GpsDeviceView {
  id: string;
  organizationId: string;
  integrationConfigId: string;
  vehicleId: string | null;
  deviceIdentifier: string;
  imeiOrSerial: string | null;
  hardwareModel: string | null;
  connectionStatus: DeviceConnectionStatus;
  lastTelemetryAt: string | null;
  isSimulated: boolean;
}

export interface ActiveTripSummary {
  id: string;
  status: string;
  origin: string;
  destination: string;
}

export interface LiveVehicleTrackingView {
  vehicleId: string;
  registrationNumber: string;
  vehicleName: string;
  vehicleType?: string;
  assignedDriverName?: string | null;
  activeTrip?: ActiveTripSummary | null;
  telemetry: NormalizedTelemetry | null;
  lastUpdatedAt: string | null;
  connectionStatus: DeviceConnectionStatus;
  isSimulated: boolean;
  dataSource: TelemetryDataSource | null;
}

export interface SpatialNearbyVehicleView {
  vehicle: LiveVehicleTrackingView;
  distanceMeters: number;
}

export interface GeofenceSpatialVehiclesView {
  geofenceId: string;
  geofenceName: string;
  insideVehicleIds: string[];
  outsideVehicleIds: string[];
}

export interface VehicleRoutePlaybackSummary {
  pointCount: number;
  distanceMeters: number;
  startedAt: string | null;
  endedAt: string | null;
  maxSpeedKmh: number;
  containsSimulated: boolean;
}

export interface VehicleRoutePlaybackResponse {
  vehicleId: string;
  points: NormalizedTelemetry[];
  summary: VehicleRoutePlaybackSummary;
  nextCursor: string | null;
}

export interface GeofencePoint {
  lat: number;
  lng: number;
}

export interface GeofenceView {
  id: string;
  organizationId: string;
  name: string;
  zoneType: GeofenceZoneType;
  shapeType: GeofenceShapeType;
  centerLat: number | null;
  centerLng: number | null;
  radiusMeters: number | null;
  polygonPoints: GeofencePoint[] | null;
  isEnabled: boolean;
  assignedVehicleIds: string[];
  createdAt: string;
}

export interface GeofenceEventView {
  id: string;
  organizationId: string;
  geofenceId: string;
  geofenceName: string;
  vehicleId: string;
  eventType: GeofenceEventType;
  occurredAt: string;
}
