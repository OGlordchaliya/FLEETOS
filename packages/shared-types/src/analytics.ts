/**
 * Reporting, analytics, and controlled AI Fleet Assistant contracts.
 */

export enum ReportType {
  FLEET_UTILIZATION = 'FLEET_UTILIZATION',
  TRIP_HISTORY = 'TRIP_HISTORY',
  FUEL_EXPENSES = 'FUEL_EXPENSES',
  MAINTENANCE_EXPENSES = 'MAINTENANCE_EXPENSES',
  DRIVER_ACTIVITY = 'DRIVER_ACTIVITY',
  GEOFENCE_EVENTS = 'GEOFENCE_EVENTS',
  GPS_AVAILABILITY = 'GPS_AVAILABILITY',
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
}

export interface AiQueryResponse {
  intent: string;
  answer: string;
  dataSource: 'DATABASE_RECORD' | 'ESTIMATE' | 'CLARIFICATION_REQUIRED';
  citations: AiCitation[];
  requiresClarification: boolean;
  clarifyingPrompt?: string;
  generatedAt: string;
}
