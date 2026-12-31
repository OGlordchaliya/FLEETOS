/**
 * Core fleet domain enums and typed contracts shared across FleetOS API, Web, and Mobile.
 */

import type { DataOrigin, LocationClassification, PlanTier, VehicleStatus, DeviceConnectionStatus } from './index.js';
import type { EntityCompletenessSummary } from './completeness.js';

export enum FuelType {
  DIESEL = 'DIESEL',
  PETROL = 'PETROL',
  ELECTRIC = 'ELECTRIC',
  HYBRID = 'HYBRID',
  CNG = 'CNG',
  LPG = 'LPG',
}

export enum FuelDataSource {
  MANUAL_ENTRY = 'MANUAL_ENTRY',
  FUEL_CARD = 'FUEL_CARD',
  TELEMETRY_SENSOR = 'TELEMETRY_SENSOR',
}

export enum TripStatus {
  PLANNED = 'PLANNED',
  ASSIGNED = 'ASSIGNED',
  IN_PROGRESS = 'IN_PROGRESS',
  DELAYED = 'DELAYED',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

export enum MaintenanceType {
  PREVENTIVE = 'PREVENTIVE',
  REPAIR = 'REPAIR',
  INSPECTION = 'INSPECTION',
}

export enum MaintenanceStatus {
  SCHEDULED = 'SCHEDULED',
  IN_PROGRESS = 'IN_PROGRESS',
  COMPLETED = 'COMPLETED',
  CANCELLED = 'CANCELLED',
}

export enum DocumentEntityType {
  VEHICLE = 'VEHICLE',
  DRIVER = 'DRIVER',
  FUEL = 'FUEL',
  MAINTENANCE = 'MAINTENANCE',
  ORGANIZATION = 'ORGANIZATION',
}

export enum AlertType {
  DEVICE_OFFLINE = 'DEVICE_OFFLINE',
  GPS_UNAVAILABLE = 'GPS_UNAVAILABLE',
  GEOFENCE_ENTER = 'GEOFENCE_ENTER',
  GEOFENCE_EXIT = 'GEOFENCE_EXIT',
  TRIP_DELAY = 'TRIP_DELAY',
  MAINTENANCE_DUE = 'MAINTENANCE_DUE',
  DOCUMENT_EXPIRY = 'DOCUMENT_EXPIRY',
  VEHICLE_INACTIVE = 'VEHICLE_INACTIVE',
  SPEED_THRESHOLD = 'SPEED_THRESHOLD',
}

export enum AlertPriority {
  LOW = 'LOW',
  MEDIUM = 'MEDIUM',
  HIGH = 'HIGH',
  CRITICAL = 'CRITICAL',
}

export enum AlertStatus {
  OPEN = 'OPEN',
  ACKNOWLEDGED = 'ACKNOWLEDGED',
  RESOLVED = 'RESOLVED',
}

export enum NotificationChannel {
  IN_APP = 'IN_APP',
  EMAIL = 'EMAIL',
  PUSH = 'PUSH',
}

export interface VehicleView {
  id: string;
  organizationId: string;
  registrationNumber: string;
  name: string;
  vehicleType: string;
  manufacturer: string | null;
  model: string | null;
  year: number | null;
  fuelType: FuelType;
  odometerKm: number;
  status: VehicleStatus;
  notes?: string | null;
  dataOrigin?: DataOrigin;
  insuranceExpiry: string | null;
  registrationExpiry: string | null;
  fitnessExpiry: string | null;
  permitExpiry: string | null;
  pollutionExpiry: string | null;
  assignedDriverId: string | null;
  assignedDriverName: string | null;
  gpsDeviceCount?: number;
  primaryDeviceId?: string | null;
  primaryDeviceIdentifier?: string | null;
  gpsStatus?: DeviceConnectionStatus;
  locationClassification?: LocationClassification;
  lastLocationAt?: string | null;
  completeness?: EntityCompletenessSummary;
  createdAt: string;
  updatedAt: string;
}

export interface DriverView {
  id: string;
  organizationId: string;
  userId?: string | null;
  employeeId: string;
  fullName: string;
  phone: string | null;
  email: string | null;
  licenceNumber: string | null;
  licenceCategory: string | null;
  licenceExpiry: string | null;
  employmentStatus: string;
  availabilityStatus: string;
  assignedVehicleId?: string | null;
  assignedVehicleRegistration?: string | null;
  dataOrigin?: DataOrigin;
  completeness?: EntityCompletenessSummary;
  piiRedacted: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VehicleAssignmentHistoryView {
  id: string;
  vehicleId: string;
  driverId: string;
  driverName: string;
  driverEmployeeId: string;
  assignedAt: string;
  unassignedAt: string | null;
  isActive: boolean;
}

export interface RouteView {
  id: string;
  organizationId: string;
  name: string;
  originLabel: string;
  destinationLabel: string;
  plannedDistanceKm: number | null;
  estimatedDurationMin: number | null;
  createdAt: string;
}

export interface TripView {
  id: string;
  organizationId: string;
  routeId: string | null;
  vehicleId: string | null;
  vehicleRegistration?: string | null;
  vehicleName?: string | null;
  driverId: string | null;
  driverName?: string | null;
  status: TripStatus;
  version?: number;
  origin: string;
  destination: string;
  plannedDeparture: string;
  expectedArrival: string;
  actualDeparture: string | null;
  actualArrival: string | null;
  distanceTravelledKm: number | null;
  notes?: string | null;
  dataOrigin?: DataOrigin;
  completeness?: EntityCompletenessSummary;
  createdAt: string;
}

export interface TripEventView {
  id: string;
  tripId: string;
  eventType: string;
  notes: string | null;
  occurredAt: string;
}

export interface FuelRecordView {
  id: string;
  organizationId: string;
  vehicleId: string;
  driverId: string | null;
  recordedAt: string;
  liters: number;
  costAmount: number;
  currency: string;
  odometerKm: number;
  stationName: string | null;
  dataSource: FuelDataSource;
  isEstimated: boolean;
}

export interface FuelSummaryView {
  totalLiters: number;
  totalCost: number;
  totalDistanceKm: number;
  averageKmPerLiter: number | null;
  costPerKm: number | null;
  recordCount: number;
  containsEstimatedData: boolean;
}

export interface MaintenanceRecordView {
  id: string;
  organizationId: string;
  vehicleId: string;
  scheduleId: string | null;
  type: MaintenanceType;
  status: MaintenanceStatus;
  description: string;
  serviceProvider: string | null;
  partsCost: number;
  laborCost: number;
  totalCost: number;
  downtimeHours: number;
  servicedAt: string;
}

export enum DocumentScanStatus {
  PENDING_SCAN = 'PENDING_SCAN',
  CLEAN = 'CLEAN',
  INFECTED = 'INFECTED',
  SCAN_FAILED = 'SCAN_FAILED',
  QUARANTINED = 'QUARANTINED',
}

export interface UserSessionView {
  id: string;
  activeOrganizationId: string;
  organizationName: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface DocumentView {
  id: string;
  organizationId: string;
  entityType: DocumentEntityType;
  entityId: string;
  title: string;
  category: string;
  mimeType: string;
  sizeBytes: number;
  expiresAt: string | null;
  scanStatus?: DocumentScanStatus;
  scanEngine?: string | null;
  scannedAt?: string | null;
  quarantinedAt?: string | null;
  sha256Hex?: string | null;
  downloadAllowed?: boolean;
  createdAt: string;
}

export interface AlertView {
  id: string;
  organizationId: string;
  vehicleId: string | null;
  driverId: string | null;
  tripId: string | null;
  type: AlertType;
  priority: AlertPriority;
  status: AlertStatus;
  description: string;
  triggeredAt: string;
  resolvedAt: string | null;
}

export interface DashboardSummaryView {
  vehicles: {
    total: number;
    active: number;
    inactive: number;
    moving: number;
    stopped: number;
    maintenance: number;
    withoutDriver?: number;
    withoutGps?: number;
    staleGps?: number;
    offlineGps?: number;
    unavailableLocation?: number;
  };
  drivers: {
    total: number;
    available: number;
    assigned?: number;
    unassigned?: number;
    incompleteProfiles?: number;
  };
  trips: {
    plannedOrAssigned: number;
    planned?: number;
    assigned?: number;
    unassigned?: number;
    inProgress: number;
    delayed: number;
    completed: number;
    cancelled?: number;
  };
  gps?: {
    connectedDevices: number;
    disconnectedDevices: number;
    unassignedDevices: number;
    lastKnownVehicles: number;
    staleTelemetry: number;
    vehiclesWithoutLocation: number;
    unconfiguredVehicles: number;
  };
  completeness?: {
    completeCount: number;
    partialCount: number;
    incompleteCount: number;
    pendingVerificationCount: number;
    regulatoryAlertsCount: number;
  };
  dataClassification?: {
    activeDataMode: 'EMPTY' | 'PRODUCTION_ONLY' | 'DEMO_ONLY' | 'MIXED_ISOLATED';
    dataMode?: 'EMPTY' | 'PRODUCTION' | 'DEMO' | 'MIXED';
    productionVehicles: number;
    productionRecordsTotal?: number;
    productionRecordsByCategory?: {
      vehicles: number;
      drivers: number;
      trips: number;
      gpsDevices: number;
      fuelRecords: number;
      maintenanceRecords: number;
      alerts: number;
    };
    demonstrationVehicles: number;
    demonstrationRecordsTotal: number;
    simulatedTelemetryEventsCount: number;
    demonstrationAnalytics?: {
      alertsOpen: number;
      alertsCritical: number;
      fuelCostLast30Days: number;
      maintenanceCostLast30Days: number;
    };
  };
  alerts: {
    open: number;
    critical: number;
  };
  fuelLast30Days: {
    totalLiters: number;
    totalCost: number;
    containsEstimatedData: boolean;
  };
  maintenanceLast30Days: {
    totalCost: number;
    upcomingSchedulesCount: number;
  };
}

export interface SubscriptionEntitlementsView {
  planTier: PlanTier;
  status: string;
  trialEndsAt: string | null;
  limits: {
    maxVehicles: number;
    maxUsers: number;
    maxGpsDevices: number;
    telemetryRetentionDays: number;
    advancedAnalyticsEnabled: boolean;
    apiAccessEnabled: boolean;
    aiAssistantEnabled: boolean;
  };
  usage: {
    vehicles: number;
    users: number;
  };
}
