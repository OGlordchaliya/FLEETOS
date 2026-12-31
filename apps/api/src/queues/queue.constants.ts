import type { RawTelemetryReading } from '../gps/adapters/gps-provider-adapter.interface';

export const TELEMETRY_INGEST_QUEUE = 'telemetry-ingest';
export const TELEMETRY_DLQ_QUEUE = 'telemetry-dlq';
export const MAINTENANCE_SWEEPER_QUEUE = 'maintenance-sweeper';

export const JOB_INGEST_BATCH = 'ingest-telemetry-batch';
export const JOB_DEAD_LETTER_EVENT = 'dead-letter-telemetry-batch';
export const JOB_SWEEP_OFFLINE_DEVICES = 'sweep-offline-devices';
export const JOB_PURGE_EXPIRED_RECEIPTS = 'purge-expired-webhook-receipts';
export const JOB_SCAN_EXPIRING_DOCUMENTS = 'scan-expiring-documents';
export const JOB_PURGE_EXPIRED_EXPORTS = 'purge-expired-report-exports';
export const JOB_DRAIN_AUDIT_OUTBOX = 'drain-audit-outbox';
export const REPORT_EXPORT_QUEUE = 'report-exports';
export const JOB_GENERATE_REPORT_EXPORT = 'generate-report-export';

export const DEFAULT_JOB_ATTEMPTS = 5;
export const DEFAULT_BACKOFF_DELAY_MS = 2_000;
export const REAPER_BATCH_LIMIT = 500;
export const ORG_SCAN_BATCH_LIMIT = 100;
export const MAX_REAPER_BATCHES_PER_ORG = 20;

export type QueueDriver = 'inline' | 'bullmq';

export interface TelemetryIngestJobPayload {
  organizationId: string;
  integrationConfigId: string;
  ingestProtocol: string;
  readings: RawTelemetryReading[];
  queuedAt: string;
  webhookReceiptId?: string;
}

export interface TelemetryDeadLetterJobPayload {
  deadLetterId: string;
  organizationId: string;
  integrationConfigId: string | null;
  jobId: string;
  ingestProtocol: string;
  errorMessage: string;
  attemptsMade: number;
  failedAt: string;
}

export interface MaintenanceSweeperJobPayload {
  triggeredAt?: string;
}

export interface SweepOfflineOutcome {
  organizationsScanned: number;
  markedStale: number;
  markedOffline: number;
  alertsRaised: number;
  alertsDeduplicated: number;
}

export interface PurgeReceiptsOutcome {
  organizationsScanned: number;
  deletedReceipts: number;
}

export interface SweepExpiringDocumentsOutcome {
  organizationsScanned: number;
  alertsRaised: number;
  alertsDeduplicated: number;
}

export interface PurgeExpiredExportsOutcome {
  organizationsScanned: number;
  purgedArtifacts: number;
}

export interface DrainAuditOutboxOutcome {
  organizationsScanned: number;
  delivered: number;
  failed: number;
  deduplicated: number;
}
