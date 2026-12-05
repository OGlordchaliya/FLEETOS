'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import type {
  AlertView,
  DashboardSummaryView,
  LiveVehicleTrackingView,
  TripView,
} from '@fleetos/shared-types';
import { FleetMapPanel } from '@/components/map/FleetMapPanel';
import {
  EmptyState,
  ErrorBanner,
  KpiCard,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function OverviewPage() {
  const { apiCall, session } = useAuth();
  const [summary, setSummary] = useState<DashboardSummaryView | null>(null);
  const [live, setLive] = useState<LiveVehicleTrackingView[]>([]);
  const [alerts, setAlerts] = useState<AlertView[]>([]);
  const [trips, setTrips] = useState<TripView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setError(null);
      try {
        const [s, l, a, t] = await Promise.all([
          apiCall<DashboardSummaryView>('/dashboard/summary'),
          apiCall<LiveVehicleTrackingView[]>('/gps/live').catch(() => []),
          apiCall<AlertView[]>('/alerts').catch(() => []),
          apiCall<TripView[]>('/trips').catch(() => []),
        ]);
        if (!active) return;
        setSummary(s);
        setLive(l);
        setAlerts(a.slice(0, 5));
        setTrips(t.slice(0, 5));
      } catch (err) {
        if (!active) return;
        setError(err instanceof ApiClientError ? err.message : 'Unable to load dashboard summary.');
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [apiCall]);

  if (loading) return <LoadingState label="Loading authorized fleet overview..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Fleet Overview"
        description={`Real-time database summary for ${session?.activeOrganization.name ?? 'Organization'}`}
        actions={
          <Link
            href="/live-tracking"
            className="rounded-lg bg-sky-700 px-3.5 py-2 text-sm font-medium text-white hover:bg-sky-800"
          >
            Open Live Tracking
          </Link>
        }
      />

      {error ? <ErrorBanner message={error} /> : null}

      {summary ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard
              label="Total Vehicles"
              value={summary.vehicles.total}
              hint={`${summary.vehicles.active} active | ${summary.vehicles.moving} moving | ${summary.vehicles.maintenance} maintenance`}
              tone="info"
            />
            <KpiCard
              label="Active Trips"
              value={summary.trips.inProgress}
              hint={`${summary.trips.plannedOrAssigned} planned | ${summary.trips.delayed} delayed | ${summary.trips.completed} completed`}
              tone={summary.trips.delayed > 0 ? 'warning' : 'success'}
            />
            <KpiCard
              label="Open Alerts"
              value={summary.alerts.open}
              hint={`${summary.alerts.critical} critical alerts`}
              tone={summary.alerts.open > 0 ? 'danger' : 'success'}
            />
            <KpiCard
              label="30-Day Fuel & Maint."
              value={`${summary.fuelLast30Days.totalLiters} L`}
              hint={`Fuel: ${summary.fuelLast30Days.totalCost} | Maint: ${summary.maintenanceLast30Days.totalCost}`}
              tone={summary.fuelLast30Days.containsEstimatedData ? 'warning' : 'neutral'}
            />
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <FleetMapPanel vehicles={live} />
            </div>

            <Panel title="Vehicle Status Distribution" subtitle="Database-backed counts">
              <div className="space-y-3 text-sm">
                {[
                  ['Active', summary.vehicles.active, 'bg-emerald-500'],
                  ['Moving', summary.vehicles.moving, 'bg-sky-500'],
                  ['Stopped', summary.vehicles.stopped, 'bg-slate-400'],
                  ['Maintenance', summary.vehicles.maintenance, 'bg-amber-500'],
                  ['Inactive', summary.vehicles.inactive, 'bg-rose-500'],
                ].map(([label, count, barColor]) => {
                  const total = Math.max(1, summary.vehicles.total);
                  const pct = Math.round((Number(count) / total) * 100);
                  return (
                    <div key={String(label)}>
                      <div className="flex justify-between text-xs font-medium text-slate-700">
                        <span>{label}</span>
                        <span>{count}</span>
                      </div>
                      <div className="mt-1 h-2 w-full rounded-full bg-slate-100">
                        <div
                          className={`h-2 rounded-full ${String(barColor)}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-5 border-t border-slate-100 pt-4 text-xs text-slate-600">
                Drivers: <strong>{summary.drivers.available}</strong> available of{' '}
                <strong>{summary.drivers.total}</strong> total | Upcoming maintenance:{' '}
                <strong>{summary.maintenanceLast30Days.upcomingSchedulesCount}</strong>
              </div>
            </Panel>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Panel
              title="Recent Alerts"
              rightAction={
                <Link href="/alerts" className="text-xs font-semibold text-sky-700 hover:underline">
                  View all
                </Link>
              }
            >
              {alerts.length === 0 ? (
                <EmptyState
                  title="No active alerts"
                  description="System and operational alerts will appear here when triggered."
                />
              ) : (
                <ul className="divide-y divide-slate-100 text-sm">
                  {alerts.map((a) => (
                    <li key={a.id} className="flex items-start justify-between gap-3 py-2.5">
                      <div>
                        <p className="font-medium text-slate-900">{a.description}</p>
                        <p className="text-xs text-slate-500">
                          {a.type} · {new Date(a.triggeredAt).toLocaleString()}
                        </p>
                      </div>
                      <StatusBadge label={a.priority} />
                    </li>
                  ))}
                </ul>
              )}
            </Panel>

            <Panel
              title="Recent Trips"
              rightAction={
                <Link href="/trips" className="text-xs font-semibold text-sky-700 hover:underline">
                  Manage trips
                </Link>
              }
            >
              {trips.length === 0 ? (
                <EmptyState
                  title="No trips scheduled"
                  description="Create your first vehicle dispatch under Trips."
                />
              ) : (
                <ul className="divide-y divide-slate-100 text-sm">
                  {trips.map((t) => (
                    <li key={t.id} className="flex items-center justify-between gap-3 py-2.5">
                      <div>
                        <p className="font-medium text-slate-900">
                          {t.origin} → {t.destination}
                        </p>
                        <p className="text-xs text-slate-500">
                          Planned: {new Date(t.plannedDeparture).toLocaleString()}
                        </p>
                      </div>
                      <StatusBadge label={t.status} />
                    </li>
                  ))}
                </ul>
              )}
            </Panel>
          </div>
        </>
      ) : null}
    </div>
  );
}
