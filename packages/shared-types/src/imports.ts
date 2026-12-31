/**
 * Customer Data Readiness: Secure CSV & Excel (.xlsx) import contracts.
 */

export enum ImportEntityType {
  VEHICLES = 'VEHICLES',
  DRIVERS = 'DRIVERS',
  FUEL_RECORDS = 'FUEL_RECORDS',
  ROUTES = 'ROUTES',
}

export enum ImportSourceFormat {
  CSV = 'CSV',
  XLSX = 'XLSX',
}

export enum ImportJobStatus {
  PREVIEWED = 'PREVIEWED',
  COMPLETED = 'COMPLETED',
  FAILED = 'FAILED',
  ROLLED_BACK = 'ROLLED_BACK',
}

export interface ImportFieldSpec {
  key: string;
  label: string;
  required: boolean;
  description: string;
  aliases: string[];
}

export interface ImportEntitySpec {
  entityType: ImportEntityType;
  label: string;
  description: string;
  templateFilename: string;
  sampleCsvHeader: string;
  fields: ImportFieldSpec[];
}

export interface ImportRowIssue {
  rowNumber: number;
  field: string;
  severity: 'ERROR' | 'DUPLICATE';
  message: string;
}

export interface ImportPreviewRow {
  rowNumber: number;
  status: 'VALID' | 'DUPLICATE' | 'ERROR';
  normalizedValues: Record<string, string | number | boolean | null>;
  issues: ImportRowIssue[];
}

export interface ImportJobSummary {
  totalRows: number;
  validRows: number;
  duplicateRows: number;
  errorRows: number;
  importedRows: number;
  skippedDuplicateRows: number;
}

export interface ImportJobView {
  id: string;
  organizationId: string;
  entityType: ImportEntityType;
  sourceFormat: ImportSourceFormat;
  fileName: string;
  fileSha256: string;
  status: ImportJobStatus;
  detectedHeaders: string[];
  columnMapping: Record<string, string>;
  summary: ImportJobSummary;
  issues: ImportRowIssue[];
  previewRows?: ImportPreviewRow[];
  importedRecordCount: number;
  executedAt: string | null;
  createdAt: string;
}
