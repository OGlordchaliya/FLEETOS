'use client';

import React, { useEffect, useState } from 'react';
import {
  ReportType,
  type DashboardSummaryView,
  type ReportResponse,
} from '@fleetos/shared-types';
import {
  ErrorBanner,
  KpiCard,
  LoadingState,
  PageHeader,
  Panel,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function AnalyticsPage() {
  const { apiCall } = useAuth();
  const [summary, setSummary] = useState<DashboardSummaryView | null>(null);
  const [utilization, setUtilization] = useState<ReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const [s, u] = await Promise.all([
          apiCall<DashboardSummaryView>('/dashboard/summary'),
          apiCall<ReportResponse>(`/reports/${ReportType.FLEET_UTILIZATION}`),
        ]);
        if (!active) return;
        setSummary(s);
        setUtilization(u);
      } catch (err) {
        if (active) {
          setError(err instanceof ApiClientError ? err.message : 'Unable to load analytics.');
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [apiCall]);

  if (loading) return <LoadingState label="Computing fleet analytics..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Analytics"
        description="Operational utilization, expenditure ratios, and fleet reliability metrics."
      />
      {error ? <ErrorBanner message={error} /> : null}

      {summary ? (
        <div className="grid gap-4 sm:grid-cols-4">
          <KpiCard label="Fleet Size" value={summary.vehicles.total} tone="info" />
          <KpiCard
            label="Completed Trips"
            value={summary.trips.completed}
            hint={`${summary.trips.delayed} delayed`}
            tone="success"
          />
          <KpiCard label="30-Day Fuel Cost" value={summary.fuelLast30Days.totalCost} />
          <KpiCard label="30-Day Maint. Cost" value={summary.maintenanceLast30Days.totalCost} />
        </div>
      ) : null}

      {utilization ? (
        <Panel title="Vehicle Distance & Trip Utilization (Last 30 Days)">
          {utilization.rows.length === 0 ? (
            <p className="text-sm text-slate-600">No vehicle utilization data yet.</p>
          ) : (
            <div className="space-y-3">
              {utilization.rows.map((r, i) => {
                const dist = Number(r['distanceTravelledKm'] ?? 0);
                const maxDist = Math.max(
                  1,
                  ...utilization.rows.map((x) => Number(x['distanceTravelledKm'] ?? 0)),
                );
                const pct = Math.round((dist / maxDist) * 100);
                return (
                  <div key={i}>
                    <div className="flex justify-between text-xs font-medium text-slate-700">
                      <span>
                        {String(r['registrationNumber'])} — {String(r['vehicleName'])}
                      </span>
                      <span>
                        {dist} km ({String(r['tripCount'])} trips)
                      </span>
                    </div>
                    <div className="mt-1 h-2.5 w-full rounded-full bg-slate-100">
                      <div className="h-2.5 rounded-full bg-sky-600" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Panel>
      ) : null}
    </div>
  );
}
