/**
 * Provider-independent GPS telemetry, onboarding, and geofencing contracts.
 */

import type {
  DataOrigin,
  DeviceConnectionStatus,
  IngestProtocol,
  LocationClassification,
  NormalizedTelemetry,
  TelemetryDataSource,
} from './index.js';
import type { EntityCompletenessSummary } from './completeness.js';

export type HardwareVerificationStatus =
  | 'VERIFIED'
  | 'GENERIC_CONTRACT'
  | 'IMPLEMENTED_UNVERIFIED_LIVE'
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

export type GpsCredentialFieldType = 'secret' | 'text' | 'url';

export interface GpsProviderCredentialFieldSchema {
  key: string;
  label: string;
  type: GpsCredentialFieldType;
  required: boolean;
  placeholder?: string;
  description?: string;
  minLength?: number;
  maxLength?: number;
  autoComplete?: 'off' | 'new-password';
}

export interface GpsProviderWebhookSpec {
  timestampHeader: string;
  signatureHeader: string;
  signatureFormat: string;
  signingPayloadSpec: string;
  replayNonceHeader?: string;
  payloadShapeDescription: string;
}

export type IntegrationConnectionStatus =
  | 'NOT_CONFIGURED'
  | 'SAVED_UNVERIFIED'
  | 'VERIFIED'
  | 'FAILED'
  | 'UNSUPPORTED'
  | 'SIMULATOR_DEV';

export interface GpsProviderCatalogView {
  id: string;
  code: string;
  name: string;
  integrationMode: GpsIntegrationMode;
  requiresApproval: boolean;
  isActive: boolean;
  isSupported?: boolean;
  unsupportedReason?: string | null;
  supportsWebhook?: boolean;
  supportsPolling?: boolean;
  supportedProtocols?: IngestProtocol[];
  hardwareVerificationStatus?: HardwareVerificationStatus;
  credentialFields?: GpsProviderCredentialFieldSchema[];
  webhookSpec?: GpsProviderWebhookSpec | null;
  providerDescription?: string;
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
  integrationMode?: GpsIntegrationMode;
  connectionStatus?: IntegrationConnectionStatus;
  connectionStatusDetail?: string;
  lastErrorAt?: string | null;
  supportsWebhook?: boolean;
  supportsPolling?: boolean;
  supportedProtocols?: IngestProtocol[];
  hardwareVerificationStatus?: HardwareVerificationStatus;
  webhookIngestPath?: string | null;
  webhookSpec?: GpsProviderWebhookSpec | null;
  hasCredentials?: boolean;
  deviceCount?: number;
}

export interface IntegrationVerificationResult {
  integrationId: string;
  providerCode: string;
  connectionStatus: IntegrationConnectionStatus;
  verified: boolean;
  checkedAt: string;
  detail: string;
  webhookIngestPath?: string | null;
  webhookSpec?: GpsProviderWebhookSpec | null;
}

export interface ProviderCredentialValidationResult {
  valid: boolean;
  normalized: Record<string, string>;
  fieldErrors: Record<string, string>;
  message: string | null;
}

/**
 * Shared pure validation and normalization for provider credentials across UI and backend.
 */
export function validateProviderCredentialValues(
  providerCode: string,
  credentialFields: readonly GpsProviderCredentialFieldSchema[],
  rawCredentials: unknown,
  options?: { allowLegacySimulatorModeFlag?: boolean },
): ProviderCredentialValidationResult {
  const normalizedCode = providerCode.trim().toUpperCase();
  if (rawCredentials === null || typeof rawCredentials !== 'object' || Array.isArray(rawCredentials)) {
    return {
      valid: false,
      normalized: {},
      fieldErrors: {},
      message: `${normalizedCode} credentials must be a JSON object.`,
    };
  }

  const input = rawCredentials as Record<string, unknown>;
  const allowedKeys = new Set(credentialFields.map((field) => field.key));
  const fieldErrors: Record<string, string> = {};
  const normalized: Record<string, string> = {};

  for (const key of Object.keys(input)) {
    if (
      normalizedCode === 'SIMULATOR' &&
      options?.allowLegacySimulatorModeFlag &&
      key === 'mode' &&
      input[key] === 'dev_simulator'
    ) {
      normalized['mode'] = 'dev_simulator';
      continue;
    }
    if (!allowedKeys.has(key)) {
      fieldErrors[key] = `Unsupported credential field "${key}" for provider ${normalizedCode}.`;
    }
  }

  for (const field of credentialFields) {
    const rawValue = input[field.key];
    if (rawValue === undefined || rawValue === null) {
      if (field.required) {
        fieldErrors[field.key] = `${field.label} (${field.key}) is required for ${normalizedCode}.`;
      }
      continue;
    }

    if (typeof rawValue !== 'string') {
      fieldErrors[field.key] = `${field.label} (${field.key}) must be a string.`;
      continue;
    }

    const trimmed = rawValue.trim();
    if (trimmed.length === 0) {
      if (field.required) {
        fieldErrors[field.key] = `${field.label} (${field.key}) cannot be blank.`;
      }
      continue;
    }

    if (field.minLength !== undefined && trimmed.length < field.minLength) {
      fieldErrors[field.key] =
        `${normalizedCode} requires a ${field.key} string of at least ${field.minLength} characters.`;
      continue;
    }

    if (field.maxLength !== undefined && trimmed.length > field.maxLength) {
      fieldErrors[field.key] =
        `${normalizedCode} requires a ${field.key} string of at most ${field.maxLength} characters.`;
      continue;
    }

    if (field.type === 'url') {
      try {
        const parsedUrl = new URL(trimmed);
        if (parsedUrl.protocol !== 'https:') {
          fieldErrors[field.key] = `${field.label} (${field.key}) must use https://.`;
          continue;
        }
      } catch {
        fieldErrors[field.key] = `${field.label} (${field.key}) must be a valid HTTPS URL.`;
        continue;
      }
    }

    normalized[field.key] = trimmed;
  }

  if (
    normalizedCode === 'GEOTAB' &&
    Object.keys(fieldErrors).length === 0 &&
    !normalized['password'] &&
    !normalized['sessionId']
  ) {
    fieldErrors['password'] =
      'GEOTAB credentials require either a password or an active sessionId.';
  }

  const firstError = Object.values(fieldErrors)[0] ?? null;
  return {
    valid: firstError === null,
    normalized,
    fieldErrors,
    message: firstError,
  };
}

export interface GpsDeviceView {
  id: string;
  organizationId: string;
  integrationConfigId: string;
  vehicleId: string | null;
  assignedVehicleRegistration?: string | null;
  deviceIdentifier: string;
  imeiOrSerial: string | null;
  hardwareModel: string | null;
  connectionStatus: DeviceConnectionStatus;
  locationClassification?: LocationClassification;
  lastTelemetryAt: string | null;
  lastLatitude?: number | null;
  lastLongitude?: number | null;
  lastSpeedKmh?: number | null;
  lastHeading?: number | null;
  isSimulated: boolean;
  dataOrigin?: DataOrigin;
  completeness?: EntityCompletenessSummary;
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
  locationClassification?: LocationClassification;
  hasConfiguredGps?: boolean;
  configuredDeviceCount?: number;
  dataOrigin?: DataOrigin;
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

export interface GpsProviderDeviceRecord {
  deviceIdentifier: string;
  name?: string | null;
  imeiOrSerial?: string | null;
  hardwareModel?: string | null;
  vin?: string | null;
  licensePlate?: string | null;
}

export interface GpsProviderSyncResultView {
  integrationId: string;
  providerCode: string;
  accepted: number;
  duplicates: number;
  rejected: number;
  pagesFetched: number;
  lastSyncedAt: string | null;
  cursorUpdated: boolean;
}

export interface GpsDeviceSyncResultView {
  integrationId: string;
  providerCode: string;
  discovered: number;
  created: number;
  updated: number;
  skippedExisting: number;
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
