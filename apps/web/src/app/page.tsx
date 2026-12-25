'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import type {
  AlertView,
  DashboardSummaryView,
  LiveVehicleTrackingView,
  TripView,
} from '@fleetos/shared-types';
import { ArrowUpRight } from 'lucide-react';
import { FleetMapPanel } from '@/components/map/FleetMapPanel';
import { ClipDiv } from '@/components/ui/ClipDiv';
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
          <>
            <Link
              href="/integrations"
              className="rounded-xl border border-[#dcd7d0] bg-white px-3.5 py-2 text-sm font-medium text-[#111111] transition hover:bg-stone-50"
            >
              GPS Providers
            </Link>
            <Link
              href="/live-tracking"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#111111] px-4 py-2 text-sm font-medium text-white transition hover:bg-red-500"
            >
              Open Live Tracking
              <ArrowUpRight className="h-4 w-4" />
            </Link>
          </>
        }
      />

      {error ? <ErrorBanner message={error} /> : null}

      {summary ? (
        <>
          <div className="grid items-stretch gap-5 lg:grid-cols-12">
            <div className="lg:col-span-7">
              <ClipDiv
                imgSrc="/skiperv1/common/img_p11.png"
                imgAlt="Active convoy operational command view"
                className="aspect-[16/7] lg:w-full"
                overlayClassName="bg-gradient-to-r from-black/80 via-black/45 to-black/15"
                contentClassName="flex h-full flex-col items-start justify-between p-5 text-left sm:p-7"
                priority
              >
                <div className="flex items-center gap-2 rounded-full border border-white/20 bg-black/50 px-3 py-1 text-[11px] font-semibold tracking-wider text-white uppercase backdrop-blur-sm">
                  <span className="h-1.5 w-1.5 rounded-full bg-red-500" />
                  <span>Hover to Inspect Telemetry Surface</span>
                </div>
                <div className="mt-4">
                  <h2 className="font-cal-sans text-2xl text-white sm:text-3xl">
                    Active Convoy <span className="text-red-500">Command Center</span>
                  </h2>
                  <p className="mt-1 max-w-lg text-xs text-stone-200 sm:text-sm">
                    {summary.vehicles.moving} vehicles moving · {summary.trips.inProgress} live
                    dispatches · {summary.alerts.open} open alerts requiring review.
                  </p>
                </div>
              </ClipDiv>
            </div>

            <div className="grid grid-cols-2 gap-4 lg:col-span-5">
              <KpiCard
                label="Total Vehicles"
                value={summary.vehicles.total}
                hint={`${summary.vehicles.active} active | ${summary.vehicles.moving} moving | ${summary.vehicles.maintenance} maint.`}
                tone="info"
              />
              <KpiCard
                label="Active Trips"
                value={summary.trips.inProgress}
                hint={`${summary.trips.plannedOrAssigned} planned | ${summary.trips.delayed} delayed`}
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
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <FleetMapPanel vehicles={live} />
            </div>

            <Panel title="Vehicle Status Distribution" subtitle="Database-backed counts">
              <div className="space-y-3 text-sm">
                {[
                  ['Active', summary.vehicles.active, 'bg-emerald-500'],
                  ['Moving', summary.vehicles.moving, 'bg-[#111111]'],
                  ['Stopped', summary.vehicles.stopped, 'bg-stone-400'],
                  ['Maintenance', summary.vehicles.maintenance, 'bg-amber-500'],
                  ['Inactive', summary.vehicles.inactive, 'bg-red-500'],
                ].map(([label, count, barColor]) => {
                  const total = Math.max(1, summary.vehicles.total);
                  const pct = Math.round((Number(count) / total) * 100);
                  return (
                    <div key={String(label)}>
                      <div className="flex justify-between text-xs font-medium text-stone-700">
                        <span>{label}</span>
                        <span className="tabular-nums">{count}</span>
                      </div>
                      <div className="mt-1 h-2 w-full rounded-full bg-[#f5f4f3]">
                        <div
                          className={`h-2 rounded-full ${String(barColor)}`}
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
              <div className="mt-5 border-t border-[#f0ede9] pt-4 text-xs text-stone-600">
                Drivers: <strong className="text-[#111111]">{summary.drivers.available}</strong>{' '}
                available of <strong className="text-[#111111]">{summary.drivers.total}</strong>{' '}
                total | Upcoming maintenance:{' '}
                <strong className="text-[#111111]">
                  {summary.maintenanceLast30Days.upcomingSchedulesCount}
                </strong>
              </div>
            </Panel>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            <Panel
              title="Recent Alerts"
              rightAction={
                <Link href="/alerts" className="text-xs font-semibold text-red-600 hover:underline">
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
                <ul className="divide-y divide-[#f0ede9] text-sm">
                  {alerts.map((a) => (
                    <li key={a.id} className="flex items-start justify-between gap-3 py-2.5">
                      <div>
                        <p className="font-medium text-[#111111]">{a.description}</p>
                        <p className="text-xs text-stone-500">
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
                <Link href="/trips" className="text-xs font-semibold text-red-600 hover:underline">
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
                <ul className="divide-y divide-[#f0ede9] text-sm">
                  {trips.map((t) => (
                    <li key={t.id} className="flex items-center justify-between gap-3 py-2.5">
                      <div>
                        <p className="font-medium text-[#111111]">
                          {t.origin} → {t.destination}
                        </p>
                        <p className="text-xs text-stone-500">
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
