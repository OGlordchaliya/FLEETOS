/**
 * FleetOS Data Completeness Engine, Adaptive Location Classification,
 * Unassigned Assets Inbox & Demonstration Data Contracts.
 *
 * Designed as pure, deterministic rules shared across Backend API and Web UI
 * so incomplete operational information never blocks core fleet workflows
 * while operational warnings vs regulatory risks stay clearly distinguished.
 */

import type { DataOrigin, LocationClassification, DeviceConnectionStatus } from './index.js';

export enum CompletenessStatus {
  COMPLETE = 'COMPLETE',
  PARTIAL = 'PARTIAL',
  INCOMPLETE = 'INCOMPLETE',
  PENDING_VERIFICATION = 'PENDING_VERIFICATION',
}

export enum CompletenessIssueSeverity {
  INFO = 'INFO',
  OPERATIONAL_WARNING = 'OPERATIONAL_WARNING',
  REGULATORY_RISK = 'REGULATORY_RISK',
}

export interface CompletenessIssue {
  code: string;
  message: string;
  severity: CompletenessIssueSeverity;
  field?: string;
  actionLabel: string;
  actionHref: string;
}

export interface EntityCompletenessSummary {
  status: CompletenessStatus;
  score: number; // 0..100
  summaryMessage: string;
  missingFields: string[];
  issues: CompletenessIssue[];
  hasRegulatoryRisk: boolean;
}

export const GPS_LIVE_THRESHOLD_MS = 5 * 60 * 1000;
export const GPS_STALE_THRESHOLD_MS = 30 * 60 * 1000;
export const GPS_LAST_KNOWN_THRESHOLD_MS = 24 * 60 * 60 * 1000;

/**
 * Computes unambiguous 6-state vehicle/device location classification.
 * Never classifies coordinates older than 5 minutes as LIVE.
 */
export function classifyLocationStatus(
  lastTelemetryAt: Date | string | null | undefined,
  hasConfiguredGps: boolean,
  now: Date = new Date(),
): LocationClassification {
  if (!lastTelemetryAt) {
    return hasConfiguredGps
      ? ('UNAVAILABLE' as LocationClassification)
      : ('NOT_CONFIGURED' as LocationClassification);
  }
  const ts = typeof lastTelemetryAt === 'string' ? new Date(lastTelemetryAt) : lastTelemetryAt;
  if (Number.isNaN(ts.getTime())) {
    return hasConfiguredGps
      ? ('UNAVAILABLE' as LocationClassification)
      : ('NOT_CONFIGURED' as LocationClassification);
  }
  const ageMs = now.getTime() - ts.getTime();
  if (ageMs <= GPS_LIVE_THRESHOLD_MS) {
    return 'LIVE' as LocationClassification;
  }
  if (ageMs <= GPS_STALE_THRESHOLD_MS) {
    return 'STALE' as LocationClassification;
  }
  if (ageMs <= GPS_LAST_KNOWN_THRESHOLD_MS) {
    return 'LAST_KNOWN' as LocationClassification;
  }
  return 'OFFLINE' as LocationClassification;
}

function finalizeCompleteness(
  issues: CompletenessIssue[],
  missingFields: string[],
  totalChecks: number,
  completeMessage: string,
  pendingVerificationCheck?: boolean,
): EntityCompletenessSummary {
  const passed = Math.max(0, totalChecks - missingFields.length);
  const score = Math.round((passed / Math.max(1, totalChecks)) * 100);
  const hasRegulatoryRisk = issues.some(
    (i) => i.severity === CompletenessIssueSeverity.REGULATORY_RISK,
  );
  const hasOperationalWarning = issues.some(
    (i) => i.severity === CompletenessIssueSeverity.OPERATIONAL_WARNING,
  );

  let status: CompletenessStatus;
  if (issues.length === 0) {
    status = CompletenessStatus.COMPLETE;
  } else if (pendingVerificationCheck && !hasRegulatoryRisk && !hasOperationalWarning) {
    status = CompletenessStatus.PENDING_VERIFICATION;
  } else if (hasRegulatoryRisk || (hasOperationalWarning && missingFields.length >= 2)) {
    status = CompletenessStatus.INCOMPLETE;
  } else {
    status = CompletenessStatus.PARTIAL;
  }

  return {
    status,
    score,
    summaryMessage: issues[0]?.message ?? completeMessage,
    missingFields,
    issues,
    hasRegulatoryRisk,
  };
}

export function evaluateVehicleCompleteness(
  input: {
    vehicleType?: string | null;
    manufacturer?: string | null;
    model?: string | null;
    year?: number | null;
    assignedDriverId?: string | null;
    gpsDeviceCount?: number;
    hasTelemetry?: boolean;
    insuranceExpiry?: string | Date | null;
    registrationExpiry?: string | Date | null;
    fitnessExpiry?: string | Date | null;
    permitExpiry?: string | Date | null;
    pollutionExpiry?: string | Date | null;
  },
  now: Date = new Date(),
): EntityCompletenessSummary {
  const issues: CompletenessIssue[] = [];
  const missingFields: string[] = [];

  if (!input.assignedDriverId) {
    missingFields.push('assignedDriverId');
    issues.push({
      code: 'VEHICLE_NO_DRIVER',
      message: 'Vehicle registered — Driver assignment pending.',
      severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
      field: 'assignedDriverId',
      actionLabel: 'Assign Driver',
      actionHref: '/inbox',
    });
  }

  const deviceCount = input.gpsDeviceCount ?? 0;
  if (deviceCount === 0) {
    missingFields.push('gpsDevice');
    issues.push({
      code: 'VEHICLE_NO_GPS',
      message: 'Vehicle registered — GPS configuration pending.',
      severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
      field: 'gpsDevice',
      actionLabel: 'Configure GPS',
      actionHref: '/integrations',
    });
  } else if (!input.hasTelemetry) {
    missingFields.push('gpsTelemetry');
    issues.push({
      code: 'VEHICLE_GPS_PENDING_FIX',
      message: 'GPS device mapped — awaiting first telemetry ping.',
      severity: CompletenessIssueSeverity.INFO,
      field: 'gpsTelemetry',
      actionLabel: 'Check GPS Integrations',
      actionHref: '/integrations',
    });
  }

  if (
    !input.manufacturer ||
    !input.model ||
    !input.year ||
    !input.vehicleType ||
    input.vehicleType === 'UNSPECIFIED'
  ) {
    missingFields.push('vehicleSpecs');
    issues.push({
      code: 'VEHICLE_MISSING_SPECS',
      message: 'Vehicle profile partial — optional make, model, or year pending.',
      severity: CompletenessIssueSeverity.INFO,
      field: 'vehicleSpecs',
      actionLabel: 'Complete Vehicle Specs',
      actionHref: '/vehicles',
    });
  }

  const expiries = [
    input.insuranceExpiry,
    input.registrationExpiry,
    input.fitnessExpiry,
    input.permitExpiry,
    input.pollutionExpiry,
  ];
  const anyExpired = expiries.some((val) => {
    if (!val) return false;
    const d = typeof val === 'string' ? new Date(val) : val;
    return !Number.isNaN(d.getTime()) && d < now;
  });
  if (anyExpired) {
    missingFields.push('complianceRenewal');
    issues.push({
      code: 'VEHICLE_COMPLIANCE_EXPIRED',
      message: 'Vehicle regulatory compliance date expired — renewal required.',
      severity: CompletenessIssueSeverity.REGULATORY_RISK,
      field: 'complianceRenewal',
      actionLabel: 'Update Compliance Dates',
      actionHref: '/vehicles',
    });
  }

  return finalizeCompleteness(
    issues,
    missingFields,
    4,
    'Vehicle ready with driver, GPS, and specs.',
    deviceCount > 0 && !input.hasTelemetry && issues.length === 1,
  );
}

export function evaluateDriverCompleteness(
  input: {
    licenceNumber?: string | null;
    licenceExpiry?: string | Date | null;
    phone?: string | null;
    userId?: string | null;
    assignedVehicleId?: string | null;
    piiRedacted?: boolean;
  },
  now: Date = new Date(),
): EntityCompletenessSummary {
  const issues: CompletenessIssue[] = [];
  const missingFields: string[] = [];

  if (!input.piiRedacted && !input.licenceNumber) {
    missingFields.push('licenceNumber');
    issues.push({
      code: 'DRIVER_MISSING_LICENCE',
      message: 'Driver registered — driving licence number required.',
      severity: CompletenessIssueSeverity.REGULATORY_RISK,
      field: 'licenceNumber',
      actionLabel: 'Add Licence Number',
      actionHref: '/drivers',
    });
  }

  if (input.licenceExpiry) {
    const exp =
      typeof input.licenceExpiry === 'string' ? new Date(input.licenceExpiry) : input.licenceExpiry;
    if (!Number.isNaN(exp.getTime()) && exp < now) {
      missingFields.push('licenceExpiry');
      issues.push({
        code: 'DRIVER_LICENCE_EXPIRED',
        message: 'Driver licence expired — regulatory renewal required before dispatch.',
        severity: CompletenessIssueSeverity.REGULATORY_RISK,
        field: 'licenceExpiry',
        actionLabel: 'Update Licence Expiry',
        actionHref: '/drivers',
      });
    }
  } else {
    missingFields.push('licenceExpiry');
    issues.push({
      code: 'DRIVER_MISSING_LICENCE_EXPIRY',
      message: 'Driver profile partial — licence expiry date pending.',
      severity: CompletenessIssueSeverity.INFO,
      field: 'licenceExpiry',
      actionLabel: 'Set Licence Expiry',
      actionHref: '/drivers',
    });
  }

  if (!input.assignedVehicleId) {
    missingFields.push('assignedVehicleId');
    issues.push({
      code: 'DRIVER_NO_VEHICLE',
      message: 'Driver registered — Vehicle assignment pending.',
      severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
      field: 'assignedVehicleId',
      actionLabel: 'Assign Vehicle',
      actionHref: '/inbox',
    });
  }

  if (!input.piiRedacted && !input.phone) {
    missingFields.push('phone');
    issues.push({
      code: 'DRIVER_MISSING_PHONE',
      message: 'Driver contact phone pending.',
      severity: CompletenessIssueSeverity.INFO,
      field: 'phone',
      actionLabel: 'Add Contact Phone',
      actionHref: '/drivers',
    });
  }

  return finalizeCompleteness(issues, missingFields, 4, 'Driver profile complete and assigned.');
}

export function evaluateGpsDeviceCompleteness(input: {
  vehicleId?: string | null;
  lastTelemetryAt?: string | Date | null;
  connectionStatus?: DeviceConnectionStatus;
}): EntityCompletenessSummary {
  const issues: CompletenessIssue[] = [];
  const missingFields: string[] = [];

  if (!input.vehicleId && input.lastTelemetryAt) {
    missingFields.push('vehicleId');
    issues.push({
      code: 'GPS_UNMAPPED_CONNECTED',
      message: 'GPS device connected — Vehicle mapping pending.',
      severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
      field: 'vehicleId',
      actionLabel: 'Map to Vehicle',
      actionHref: '/inbox',
    });
  } else if (!input.vehicleId) {
    missingFields.push('vehicleId', 'lastTelemetryAt');
    issues.push({
      code: 'GPS_UNMAPPED_UNCONFIGURED',
      message: 'GPS device registered — Vehicle mapping and telemetry pending.',
      severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
      field: 'vehicleId',
      actionLabel: 'Map & Verify Device',
      actionHref: '/inbox',
    });
  } else if (!input.lastTelemetryAt) {
    missingFields.push('lastTelemetryAt');
    issues.push({
      code: 'GPS_AWAITING_TELEMETRY',
      message: 'GPS device mapped — awaiting initial telemetry ping.',
      severity: CompletenessIssueSeverity.INFO,
      field: 'lastTelemetryAt',
      actionLabel: 'Verify Telemetry',
      actionHref: '/integrations',
    });
  } else if (
    input.connectionStatus === 'STALE' ||
    input.connectionStatus === 'OFFLINE'
  ) {
    missingFields.push('freshTelemetry');
    issues.push({
      code: 'GPS_TELEMETRY_AGED',
      message: `GPS device ${input.connectionStatus.toLowerCase()} — showing last known coordinates only.`,
      severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
      field: 'freshTelemetry',
      actionLabel: 'Inspect Device Health',
      actionHref: '/integrations',
    });
  }

  return finalizeCompleteness(
    issues,
    missingFields,
    3,
    'GPS device mapped and reporting live telemetry.',
    !input.lastTelemetryAt,
  );
}

export function evaluateTripCompleteness(input: {
  vehicleId?: string | null;
  driverId?: string | null;
  routeId?: string | null;
}): EntityCompletenessSummary {
  const issues: CompletenessIssue[] = [];
  const missingFields: string[] = [];

  if (!input.vehicleId && !input.driverId) {
    missingFields.push('vehicleId', 'driverId');
    issues.push({
      code: 'TRIP_UNASSIGNED',
      message: 'Trip planned — Vehicle and driver assignments pending.',
      severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
      field: 'vehicleId',
      actionLabel: 'Assign Vehicle & Driver',
      actionHref: '/inbox',
    });
  } else if (!input.vehicleId) {
    missingFields.push('vehicleId');
    issues.push({
      code: 'TRIP_NO_VEHICLE',
      message: 'Trip planned — Vehicle assignment pending.',
      severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
      field: 'vehicleId',
      actionLabel: 'Assign Vehicle',
      actionHref: '/inbox',
    });
  } else if (!input.driverId) {
    missingFields.push('driverId');
    issues.push({
      code: 'TRIP_NO_DRIVER',
      message: 'Trip planned — Driver assignment pending.',
      severity: CompletenessIssueSeverity.OPERATIONAL_WARNING,
      field: 'driverId',
      actionLabel: 'Assign Driver',
      actionHref: '/inbox',
    });
  }

  return finalizeCompleteness(issues, missingFields, 2, 'Trip has vehicle and driver assigned.');
}

export type InboxItemCategory =
  | 'UNMAPPED_GPS'
  | 'VEHICLE_WITHOUT_DRIVER'
  | 'VEHICLE_WITHOUT_GPS'
  | 'DRIVER_UNASSIGNED'
  | 'TRIP_UNASSIGNED'
  | 'INCOMPLETE_RECORD';

export interface InboxItemView {
  id: string;
  entityType: 'GPS_DEVICE' | 'VEHICLE' | 'DRIVER' | 'TRIP';
  entityId: string;
  category: InboxItemCategory;
  title: string;
  subtitle: string;
  status: CompletenessStatus;
  severity: CompletenessIssueSeverity;
  message: string;
  actionLabel: string;
  actionHref: string;
  dataOrigin: DataOrigin;
  metadata?: Record<string, string | number | boolean | null>;
}

export type InboxSortField = 'severity' | 'title' | 'category' | 'entityType' | 'dataOrigin';

export interface InboxPaginationMeta {
  page: number;
  limit: number;
  totalItems: number;
  filteredItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPrevPage: boolean;
  sortBy: InboxSortField;
  sortOrder: 'asc' | 'desc';
}

export interface UnassignedInboxView {
  generatedAt: string;
  totals: {
    all: number;
    unmappedGpsDevices: number;
    vehiclesWithoutDriver: number;
    vehiclesWithoutGps: number;
    unassignedDrivers: number;
    unassignedTrips: number;
    incompleteProfiles: number;
    regulatoryRisks: number;
  };
  pagination?: InboxPaginationMeta;
  items: InboxItemView[];
}

export interface DemoDataStatusView {
  organizationId: string;
  hasDemoData: boolean;
  hasProductionData: boolean;
  counts: {
    vehicles: number;
    drivers: number;
    routes: number;
    trips: number;
    gpsDevices: number;
    telemetryEvents: number;
    fuelRecords: number;
    maintenanceRecords: number;
    alerts: number;
    total: number;
  };
  notice: string;
}

export interface ProvisionDemoDataResult {
  status: DemoDataStatusView;
  created: {
    integrationConfigs: number;
    vehicles: number;
    drivers: number;
    gpsDevices: number;
    routes: number;
    trips: number;
    telemetryEvents: number;
    fuelRecords: number;
    maintenanceRecords: number;
    alerts: number;
  };
}

export interface CleanupDemoDataResult {
  removed: Record<string, number>;
  productionRecordsUntouched: number;
  status: DemoDataStatusView;
}
