'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ImportEntityType,
  ImportJobStatus,
  ImportSourceFormat,
  type ImportEntitySpec,
  type ImportJobView,
} from '@fleetos/shared-types';
import {
  Button,
  EmptyState,
  ErrorBanner,
  InfoBanner,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
  SuccessBanner,
} from '@/components/ui/DesignSystem';
import {
  API_BASE_URL,
  ApiClientError,
  refreshAccessTokenSingleFlight,
} from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

const MAX_IMPORT_BYTES = 5 * 1024 * 1024;

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const raw = typeof reader.result === 'string' ? reader.result : '';
      const comma = raw.indexOf(',');
      resolve(comma >= 0 ? raw.slice(comma + 1) : raw);
    };
    reader.onerror = () => reject(new Error('Unable to read selected spreadsheet.'));
    reader.readAsDataURL(file);
  });
}

export default function ImportsPage() {
  const { apiCall, applyAccessToken, session } = useAuth();
  const [specs, setSpecs] = useState<ImportEntitySpec[]>([]);
  const [jobs, setJobs] = useState<ImportJobView[]>([]);
  const [activeJob, setActiveJob] = useState<ImportJobView | null>(null);
  const [entityType, setEntityType] = useState<ImportEntityType>(ImportEntityType.VEHICLES);
  const [sourceFormat, setSourceFormat] = useState<ImportSourceFormat>(ImportSourceFormat.CSV);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [cachedBase64, setCachedBase64] = useState<string | null>(null);
  const [columnMapping, setColumnMapping] = useState<Record<string, string>>({});
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, j] = await Promise.all([
        apiCall<ImportEntitySpec[]>('/imports/specs'),
        apiCall<ImportJobView[]>('/imports'),
      ]);
      setSpecs(s);
      setJobs(j);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load data import module.');
    } finally {
      setLoading(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void load();
  }, [load]);

  const currentSpec = useMemo(
    () => specs.find((s) => s.entityType === entityType) ?? null,
    [entityType, specs],
  );

  const handleFileSelected = (file: File | null) => {
    setSelectedFile(file);
    setCachedBase64(null);
    setActiveJob(null);
    setColumnMapping({});
    if (file && file.name.toLowerCase().endsWith('.xlsx')) {
      setSourceFormat(ImportSourceFormat.XLSX);
    } else if (file) {
      setSourceFormat(ImportSourceFormat.CSV);
    }
  };

  const handleDownloadTemplate = () => {
    if (!currentSpec) return;
    const blob = new Blob([`${currentSpec.sampleCsvHeader}\n`], {
      type: 'text/csv;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = currentSpec.templateFilename;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const runPreview = async (customMapping?: Record<string, string>) => {
    setError(null);
    setNotice(null);
    if (!selectedFile && !cachedBase64) {
      setError('Choose a CSV or Excel (.xlsx) file to preview.');
      return;
    }
    if (selectedFile && selectedFile.size > MAX_IMPORT_BYTES) {
      setError('Import file exceeds the 5 MB limit.');
      return;
    }

    setSubmitting(true);
    try {
      const contentBase64 = cachedBase64 ?? (await readFileAsBase64(selectedFile!));
      setCachedBase64(contentBase64);

      const previewed = await apiCall<ImportJobView>('/imports/preview', {
        method: 'POST',
        body: {
          entityType,
          sourceFormat,
          fileName: selectedFile?.name ?? 'upload.csv',
          contentBase64,
          ...(customMapping && Object.keys(customMapping).length > 0
            ? { columnMapping: customMapping }
            : {}),
        },
      });
      setActiveJob(previewed);
      setColumnMapping(previewed.columnMapping);
      setNotice(
        `Previewed ${previewed.summary.totalRows} row(s): ${previewed.summary.validRows} valid, ${previewed.summary.duplicateRows} duplicate(s), ${previewed.summary.errorRows} error(s).`,
      );
      await load();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Failed to preview import file.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleExecute = async () => {
    if (!activeJob) return;
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const completed = await apiCall<ImportJobView>(`/imports/${activeJob.id}/execute`, {
        method: 'POST',
        body: { skipDuplicates },
      });
      setActiveJob(completed);
      setSelectedFile(null);
      setCachedBase64(null);
      if (fileRef.current) fileRef.current.value = '';
      setNotice(
        `Imported ${completed.summary.importedRows} record(s) atomically (${completed.summary.skippedDuplicateRows} duplicates skipped).`,
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to execute import batch.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRollback = async (jobId: string) => {
    setError(null);
    setNotice(null);
    setSubmitting(true);
    try {
      const rolledBack = await apiCall<ImportJobView>(`/imports/${jobId}/rollback`, {
        method: 'POST',
      });
      if (activeJob?.id === jobId) setActiveJob(rolledBack);
      setNotice('Completed import batch safely rolled back.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to roll back import batch.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownloadErrorsCsv = async (jobId: string) => {
    if (!session?.accessToken) return;
    setError(null);
    try {
      const exec = (token: string) =>
        fetch(`${API_BASE_URL}/imports/${jobId}/errors.csv`, {
          headers: { Authorization: `Bearer ${token}` },
          credentials: 'include',
        });
      let res = await exec(session.accessToken);
      if (res.status === 401) {
        const nextToken = await refreshAccessTokenSingleFlight(session.accessToken);
        if (nextToken) {
          applyAccessToken?.(nextToken);
          res = await exec(nextToken);
        }
      }
      if (!res.ok) throw new Error(`Failed to download error CSV (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `import-errors-${jobId.slice(0, 8)}.csv`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to download error report.');
    }
  };

  if (loading) return <LoadingState label="Loading customer data import workbench..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Data Import Readiness"
        description="Upload existing CSV or Excel (.xlsx) fleet spreadsheets with column mapping, dry-run validation preview, duplicate detection, and atomic rollback."
        actions={
          currentSpec ? (
            <Button variant="secondary" onClick={handleDownloadTemplate}>
              Download Empty {currentSpec.entityType} Header Template
            </Button>
          ) : null
        }
      />

      <InfoBanner message="Optional onboarding tool: you can operate FleetOS immediately by adding vehicles or trips manually, or bulk-import up to 2,000 rows per batch with strict validation before anything commits." />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      <Panel title="Step 1 · Upload & Preview Spreadsheet">
        <div className="grid gap-3 sm:grid-cols-4 sm:items-end">
          <div>
            <label htmlFor="import-entity" className="mb-1 block text-xs font-semibold text-slate-700">
              Dataset Type
            </label>
            <select
              id="import-entity"
              value={entityType}
              onChange={(e) => {
                setEntityType(e.target.value as ImportEntityType);
                setActiveJob(null);
                setColumnMapping({});
              }}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              {specs.map((s) => (
                <option key={s.entityType} value={s.entityType}>
                  {s.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="import-format" className="mb-1 block text-xs font-semibold text-slate-700">
              File Format
            </label>
            <select
              id="import-format"
              value={sourceFormat}
              onChange={(e) => setSourceFormat(e.target.value as ImportSourceFormat)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value={ImportSourceFormat.CSV}>CSV (.csv)</option>
              <option value={ImportSourceFormat.XLSX}>Excel (.xlsx)</option>
            </select>
          </div>
          <div>
            <label htmlFor="import-file" className="mb-1 block text-xs font-semibold text-slate-700">
              Select File (max 5 MB)
            </label>
            <input
              ref={fileRef}
              id="import-file"
              type="file"
              accept=".csv,.xlsx"
              onChange={(e) => handleFileSelected(e.target.files?.[0] ?? null)}
              className="w-full rounded-lg border border-slate-300 px-2 py-1.5 text-xs"
            />
          </div>
          <Button
            disabled={submitting || (!selectedFile && !cachedBase64)}
            onClick={() => void runPreview()}
          >
            {submitting ? 'Validating...' : 'Preview & Validate'}
          </Button>
        </div>

        {currentSpec ? (
          <p className="mt-3 text-xs text-stone-600">
            Required fields:{' '}
            <strong>
              {currentSpec.fields
                .filter((f) => f.required)
                .map((f) => f.key)
                .join(', ')}
            </strong>
          </p>
        ) : null}
      </Panel>

      {activeJob ? (
        <Panel
          title={`Step 2 · Preview & Column Mapping (${activeJob.status})`}
          subtitle={`${activeJob.summary.totalRows} total · ${activeJob.summary.validRows} valid · ${activeJob.summary.duplicateRows} duplicates · ${activeJob.summary.errorRows} errors`}
          rightAction={
            activeJob.issues.length > 0 ? (
              <Button variant="secondary" onClick={() => void handleDownloadErrorsCsv(activeJob.id)}>
                Download Error CSV ({activeJob.issues.length})
              </Button>
            ) : null
          }
        >
          {activeJob.status === ImportJobStatus.PREVIEWED && currentSpec ? (
            <div className="mb-5 space-y-3 rounded-xl border border-[#e5e2dd] bg-[#faf9f7] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-semibold text-[#111111] uppercase">Column Mapping</h3>
                <Button
                  variant="secondary"
                  disabled={submitting}
                  onClick={() => void runPreview(columnMapping)}
                >
                  Re-Validate Mapping
                </Button>
              </div>
              <div className="grid gap-2 sm:grid-cols-3 lg:grid-cols-4">
                {currentSpec.fields.map((field) => (
                  <div key={field.key}>
                    <label
                      htmlFor={`map-${field.key}`}
                      className="block text-[11px] font-medium text-stone-700"
                    >
                      {field.label} {field.required ? '*' : ''}
                    </label>
                    <select
                      id={`map-${field.key}`}
                      value={columnMapping[field.key] ?? ''}
                      onChange={(e) =>
                        setColumnMapping((prev) => ({ ...prev, [field.key]: e.target.value }))
                      }
                      className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2 py-1 text-xs"
                    >
                      <option value="">-- Unmapped --</option>
                      {activeJob.detectedHeaders.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {activeJob.previewRows && activeJob.previewRows.length > 0 ? (
            <div className="max-h-72 overflow-auto rounded-xl border border-[#e5e2dd]">
              <table className="min-w-full text-left text-xs">
                <thead className="bg-stone-100 text-stone-700">
                  <tr>
                    <th className="px-3 py-2">Row</th>
                    <th className="px-3 py-2">Status</th>
                    <th className="px-3 py-2">Normalized Data</th>
                    <th className="px-3 py-2">Validation Issues</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-stone-100">
                  {activeJob.previewRows.map((row) => (
                    <tr key={row.rowNumber}>
                      <td className="px-3 py-2 font-mono">{row.rowNumber}</td>
                      <td className="px-3 py-2">
                        <StatusBadge
                          label={row.status}
                          tone={
                            row.status === 'VALID'
                              ? 'success'
                              : row.status === 'DUPLICATE'
                                ? 'warning'
                                : 'danger'
                          }
                        />
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px] text-stone-700">
                        {JSON.stringify(row.normalizedValues)}
                      </td>
                      <td className="px-3 py-2 text-red-700">
                        {row.issues.map((iss) => `${iss.field}: ${iss.message}`).join(' | ') || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          {activeJob.status === ImportJobStatus.PREVIEWED ? (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={skipDuplicates}
                  onChange={(e) => setSkipDuplicates(e.target.checked)}
                />
                Skip duplicate rows already in file or organization database
              </label>
              <Button
                disabled={
                  submitting ||
                  activeJob.summary.errorRows > 0 ||
                  activeJob.summary.validRows === 0
                }
                onClick={() => void handleExecute()}
              >
                {submitting
                  ? 'Committing Batch...'
                  : `Commit ${activeJob.summary.validRows} Valid Row(s)`}
              </Button>
            </div>
          ) : null}
        </Panel>
      ) : null}

      <Panel title={`Import History & Audit Trail (${jobs.length})`}>
        {jobs.length === 0 ? (
          <EmptyState
            title="No data imports executed yet"
            description="Previewed, committed, failed, and rolled-back CSV/Excel imports appear here."
          />
        ) : (
          <ul className="divide-y divide-slate-100 text-xs">
            {jobs.map((job) => (
              <li key={job.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div>
                  <p className="font-semibold text-slate-900">
                    {job.fileName} · {job.entityType} ({job.sourceFormat})
                  </p>
                  <p className="text-slate-500">
                    Rows: {job.summary.totalRows} · Imported: {job.summary.importedRows} ·
                    Duplicates: {job.summary.duplicateRows} · Errors: {job.summary.errorRows} ·{' '}
                    {new Date(job.createdAt).toLocaleString()}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge label={job.status} />
                  {job.issues.length > 0 ? (
                    <Button variant="secondary" onClick={() => void handleDownloadErrorsCsv(job.id)}>
                      Errors CSV
                    </Button>
                  ) : null}
                  {job.status === ImportJobStatus.COMPLETED ? (
                    <Button
                      variant="danger"
                      disabled={submitting}
                      onClick={() => void handleRollback(job.id)}
                    >
                      Roll Back
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
