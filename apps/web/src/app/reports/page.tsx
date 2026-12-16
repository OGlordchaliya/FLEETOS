'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  PermissionCode,
  ReportType,
  type ReportResponse,
} from '@fleetos/shared-types';
import {
  Button,
  EmptyState,
  ErrorBanner,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
} from '@/components/ui/DesignSystem';
import { API_BASE_URL, ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

function buildReportQueryString(from: string, to: string): string {
  const params = new URLSearchParams();
  if (from) {
    const start = new Date(`${from}T00:00:00.000Z`);
    if (Number.isNaN(start.getTime())) {
      throw new Error('Invalid start date.');
    }
    params.set('from', start.toISOString());
  }
  if (to) {
    const end = new Date(`${to}T23:59:59.999Z`);
    if (Number.isNaN(end.getTime())) {
      throw new Error('Invalid end date.');
    }
    params.set('to', end.toISOString());
  }
  return params.toString() ? `?${params.toString()}` : '';
}

export default function ReportsPage() {
  const { apiCall, hasPermission, refreshSession, session } = useAuth();
  const [reportType, setReportType] = useState<ReportType>(ReportType.FLEET_UTILIZATION);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [report, setReport] = useState<ReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = buildReportQueryString(from, to);
      setReport(await apiCall<ReportResponse>(`/reports/${reportType}${qs}`));
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : err instanceof Error
            ? err.message
            : 'Unable to generate report.',
      );
    } finally {
      setLoading(false);
    }
  }, [apiCall, from, reportType, to]);

  useEffect(() => {
    void load();
  }, [load]);

  const downloadReportAsset = async (
    endpointSuffix: 'export.csv' | 'stream.csv' | 'export.pdf',
    ext: 'csv' | 'pdf',
  ) => {
    if (!session?.accessToken) return;
    setError(null);
    try {
      const qs = buildReportQueryString(from, to);
      const executeDownload = (token: string) =>
        fetch(`${API_BASE_URL}/reports/${reportType}/${endpointSuffix}${qs}`, {
          headers: { Authorization: `Bearer ${token}` },
          credentials: 'include',
        });

      let res = await executeDownload(session.accessToken);
      if (res.status === 401) {
        const refreshRes = await fetch(`${API_BASE_URL}/auth/refresh`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({}),
        });
        if (refreshRes.ok) {
          const refreshed = (await refreshRes.json()) as {
            status?: string;
            accessToken?: string;
          };
          if (refreshed.status === 'AUTHENTICATED' && refreshed.accessToken) {
            res = await executeDownload(refreshed.accessToken);
            void refreshSession();
          }
        }
      }
      if (!res.ok) {
        let message = `Export failed (${res.status})`;
        try {
          const body = (await res.json()) as { message?: string };
          if (body.message) message = body.message;
        } catch {
          // Keep fallback status message
        }
        throw new Error(message);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `fleetos-${reportType.toLowerCase()}.${ext}`;
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError(err instanceof Error ? err.message : `${ext.toUpperCase()} export failed.`);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Reports"
        description="Authorized, database-backed fleet operational and financial reports."
        actions={
          hasPermission(PermissionCode.REPORTS_EXPORT) ? (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void downloadReportAsset('export.csv', 'csv')}>
                Export CSV
              </Button>
              <Button
                variant="secondary"
                onClick={() => void downloadReportAsset('stream.csv', 'csv')}
              >
                Stream CSV
              </Button>
              <Button
                variant="secondary"
                onClick={() => void downloadReportAsset('export.pdf', 'pdf')}
              >
                Export PDF
              </Button>
            </div>
          ) : undefined
        }
      />

      {error ? <ErrorBanner message={error} /> : null}

      <Panel title="Report Filters">
        <div className="grid gap-3 sm:grid-cols-4">
          <select
            value={reportType}
            onChange={(e) => setReportType(e.target.value as ReportType)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            {Object.values(ReportType).map((rt) => (
              <option key={rt} value={rt}>
                {rt.replace(/_/g, ' ')}
              </option>
            ))}
          </select>
          <input
            type="date"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <input
            type="date"
            value={to}
            onChange={(e) => setTo(e.target.value)}
            className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
          <Button variant="secondary" onClick={() => void load()}>
            Run Report
          </Button>
        </div>
      </Panel>

      {loading ? (
        <LoadingState label="Generating report..." />
      ) : report ? (
        <Panel
          title={report.title}
          subtitle={`Generated ${new Date(report.generatedAt).toLocaleString()} · ${report.rows.length} rows`}
          rightAction={
            <div className="flex gap-1.5">
              {report.containsSimulatedData ? (
                <StatusBadge label="SIMULATED DATA" tone="warning" />
              ) : null}
              {report.containsEstimatedData ? (
                <StatusBadge label="ESTIMATED DATA" tone="warning" />
              ) : null}
            </div>
          }
        >
          {report.rows.length === 0 ? (
            <EmptyState
              title="No matching rows"
              description="Adjust date range or record operational activity first."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full divide-y divide-slate-200 text-left text-xs">
                <thead className="bg-slate-50 font-semibold text-slate-600 uppercase">
                  <tr>
                    {report.columns.map((col) => (
                      <th key={col} className="px-3 py-2.5">
                        {col}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.rows.map((row, idx) => (
                    <tr key={idx}>
                      {report.columns.map((col) => (
                        <td key={col} className="px-3 py-2 text-slate-700">
                          {String(row[col] ?? '—')}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>
      ) : null}
    </div>
  );
}
