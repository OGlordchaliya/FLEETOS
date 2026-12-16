/**
 * Reporting, analytics, and controlled AI Fleet Assistant contracts.
 */

export enum ReportType {
  FLEET_UTILIZATION = 'FLEET_UTILIZATION',
  TRIP_HISTORY = 'TRIP_HISTORY',
  FUEL_EXPENSES = 'FUEL_EXPENSES',
  MAINTENANCE_EXPENSES = 'MAINTENANCE_EXPENSES',
  COST_PER_KM = 'COST_PER_KM',
  DRIVER_ACTIVITY = 'DRIVER_ACTIVITY',
  DRIVER_SAFETY = 'DRIVER_SAFETY',
  GEOFENCE_EVENTS = 'GEOFENCE_EVENTS',
  GPS_AVAILABILITY = 'GPS_AVAILABILITY',
}

export enum ReportExportStatus {
  PENDING = 'PENDING',
  PROCESSING = 'PROCESSING',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  CANCELLED = 'CANCELLED',
}

export interface ReportExportJobView {
  id: string;
  reportType: ReportType;
  format: 'CSV' | 'PDF';
  status: ReportExportStatus;
  rowCount: number | null;
  sizeBytes: number | null;
  errorMessage: string | null;
  expiresAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

export interface ReportRow {
  [key: string]: string | number | boolean | null;
}

export interface ReportResponse {
  reportType: ReportType;
  title: string;
  generatedAt: string;
  dateRange: {
    from: string;
    to: string;
  };
  columns: string[];
  rows: ReportRow[];
  summary: Record<string, string | number | boolean>;
  containsSimulatedData: boolean;
  containsEstimatedData: boolean;
}

export interface AiQueryRequest {
  question: string;
}

export interface AiCitation {
  label: string;
  entityType: string;
  count?: number;
  period?: string;
  toolName?: string;
  queriedAt?: string;
}

export interface AiQueryResponse {
  intent: string;
  answer: string;
  dataSource: 'DATABASE_RECORD' | 'ESTIMATE' | 'CLARIFICATION_REQUIRED' | 'PROVIDER_UNAVAILABLE';
  citations: AiCitation[];
  requiresClarification: boolean;
  clarifyingPrompt?: string;
  generatedAt: string;
  providerUsed?: 'none' | 'gemini' | 'openai' | 'deterministic_tool';
  toolsInvoked?: string[];
  metrics?: Record<string, string | number | boolean>;
  dataFreshness?: 'LIVE_DB' | 'NO_DATA' | 'BLOCKED';
}
