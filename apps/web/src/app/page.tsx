'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import {
  PermissionCode,
  type AlertView,
  type DashboardSummaryView,
  type DemoDataStatusView,
  type LiveVehicleTrackingView,
  type OnboardingStatusView,
  type TripView,
} from '@fleetos/shared-types';
import { ArrowUpRight, CheckCircle2, Circle } from 'lucide-react';
import { FleetMapPanel } from '@/components/map/FleetMapPanel';
import { ClipDiv } from '@/components/ui/ClipDiv';
import {
  Button,
  EmptyState,
  ErrorBanner,
  InfoBanner,
  KpiCard,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
  SuccessBanner,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function OverviewPage() {
  const { apiCall, hasPermission, session } = useAuth();
  const [summary, setSummary] = useState<DashboardSummaryView | null>(null);
  const [onboarding, setOnboarding] = useState<OnboardingStatusView | null>(null);
  const [demoStatus, setDemoStatus] = useState<DemoDataStatusView | null>(null);
  const [live, setLive] = useState<LiveVehicleTrackingView[]>([]);
  const [alerts, setAlerts] = useState<AlertView[]>([]);
  const [trips, setTrips] = useState<TripView[]>([]);
  const [loading, setLoading] = useState(true);
  const [dismissing, setDismissing] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [s, ob, demo, l, a, t] = await Promise.all([
        apiCall<DashboardSummaryView>('/dashboard/summary'),
        apiCall<OnboardingStatusView>('/organizations/onboarding').catch(() => null),
        apiCall<DemoDataStatusView>('/demo-data/status').catch(() => null),
        apiCall<LiveVehicleTrackingView[]>('/gps/live').catch(() => []),
        apiCall<AlertView[]>('/alerts').catch(() => []),
        apiCall<TripView[]>('/trips').catch(() => []),
      ]);
      setSummary(s);
      setOnboarding(ob);
      setDemoStatus(demo);
      setLive(l);
      setAlerts(a.slice(0, 5));
      setTrips(t.slice(0, 5));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load dashboard summary.');
    } finally {
      setLoading(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  const handleDismissOnboarding = async () => {
    setDismissing(true);
    try {
      await apiCall('/organizations/current', {
        method: 'PATCH',
        body: { dismissOnboarding: true },
      });
      setOnboarding((prev) =>
        prev ? { ...prev, dismissedAt: new Date().toISOString() } : null,
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to dismiss onboarding checklist.');
    } finally {
      setDismissing(false);
    }
  };

  const handleProvisionDemo = async () => {
    setDemoBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiCall('/demo-data/provision', { method: 'POST' });
      setNotice('Synthetic demonstration dataset loaded (explicitly separated from production records).');
      await loadDashboard();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to provision demonstration data.');
    } finally {
      setDemoBusy(false);
    }
  };

  const handleCleanupDemo = async () => {
    setDemoBusy(true);
    setError(null);
    setNotice(null);
    try {
      await apiCall('/demo-data', { method: 'DELETE' });
      setNotice('Synthetic demonstration data cleaned up safely; production data untouched.');
      await loadDashboard();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to clear demonstration data.');
    } finally {
      setDemoBusy(false);
    }
  };

  if (loading) return <LoadingState label="Loading authorized fleet overview..." />;

  const showOnboardingCard = Boolean(onboarding && !onboarding.dismissedAt);
  const dataMode = summary?.dataClassification?.dataMode;
  const isEmptyFleet =
    summary !== null &&
    (dataMode === 'EMPTY' || (dataMode === undefined && summary.vehicles.total === 0));
  const canManageOrg = hasPermission(PermissionCode.ORG_MANAGE);
  const hasDemoData = Boolean(
    demoStatus?.hasDemoData || (summary?.dataClassification?.demonstrationRecordsTotal ?? 0) > 0,
  );
  const dataModeLabel =
    dataMode === 'MIXED' || summary?.dataClassification?.activeDataMode === 'MIXED_ISOLATED'
      ? 'MIXED (Demo Isolated from Prod KPIs)'
      : dataMode === 'DEMO' || hasDemoData
        ? 'Synthetic Demonstration Workspace'
        : isEmptyFleet
          ? 'Ready for First Fleet Data'
          : 'Live Production Telemetry Workspace';

  return (
    <div className="space-y-6">
      <PageHeader
        title="Fleet Overview"
        description={`Adaptive database summary for ${session?.activeOrganization.name ?? 'Organization'}`}
        actions={
          <>
            <Link
              href="/inbox"
              className="rounded-xl border border-[#dcd7d0] bg-white px-3.5 py-2 text-sm font-medium text-[#111111] transition hover:bg-stone-50"
            >
              Operations Inbox
            </Link>
            <Link
              href="/imports"
              className="rounded-xl border border-[#dcd7d0] bg-white px-3.5 py-2 text-sm font-medium text-[#111111] transition hover:bg-stone-50"
            >
              Import CSV / Excel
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
      {notice ? <SuccessBanner message={notice} /> : null}

      {hasDemoData ? (
        <InfoBanner
          message={`Demonstration Data Mode Active (${summary?.dataClassification?.demonstrationRecordsTotal ?? demoStatus?.counts.total ?? 0} labeled synthetic records; telemetry flagged isSimulated=true). Production customer records stay strictly separated.`}
        />
      ) : null}

      {showOnboardingCard && onboarding ? (
        <Panel
          title={`Customer Setup Checklist · ${onboarding.completedRequiredSteps} of ${onboarding.totalRequiredSteps} completed (${onboarding.percentComplete}%)`}
          subtitle="Set up your isolated fleet workspace progressively—add vehicles, drivers, trips, or GPS trackers in any order."
          rightAction={
            <div className="flex flex-wrap gap-2">
              {canManageOrg && !hasDemoData ? (
                <Button
                  variant="secondary"
                  disabled={demoBusy}
                  onClick={() => void handleProvisionDemo()}
                >
                  {demoBusy ? 'Loading Demo...' : 'Load Isolated Demo Data'}
                </Button>
              ) : canManageOrg && hasDemoData ? (
                <Button
                  variant="danger"
                  disabled={demoBusy}
                  onClick={() => void handleCleanupDemo()}
                >
                  {demoBusy ? 'Clearing...' : 'Clear Demo Data'}
                </Button>
              ) : null}
              {canManageOrg ? (
                <Button
                  variant="secondary"
                  disabled={dismissing}
                  onClick={() => void handleDismissOnboarding()}
                >
                  {dismissing ? 'Dismissing...' : 'Dismiss Checklist'}
                </Button>
              ) : null}
            </div>
          }
        >
          <div className="mb-4 h-2 w-full rounded-full bg-[#f5f4f3]">
            <div
              className="h-2 rounded-full bg-[#111111] transition-all"
              style={{ width: `${onboarding.percentComplete}%` }}
            />
          </div>
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {onboarding.steps.map((step) => (
              <div
                key={step.key}
                className="flex flex-col justify-between rounded-xl border border-[#e5e2dd] bg-[#faf9f7] p-3.5"
              >
                <div className="flex items-start gap-2.5">
                  {step.completed ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
                  ) : (
                    <Circle className="mt-0.5 h-4 w-4 shrink-0 text-stone-400" />
                  )}
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <p className="text-xs font-semibold text-[#111111]">{step.title}</p>
                      {!step.required ? <StatusBadge label="OPTIONAL" tone="neutral" /> : null}
                    </div>
                    <p className="mt-1 text-xs text-stone-600">{step.description}</p>
                  </div>
                </div>
                <div className="mt-3 flex justify-end">
                  <Link
                    href={step.href}
                    className="text-xs font-semibold text-red-600 hover:underline"
                  >
                    {step.completed ? 'Review' : step.ctaLabel} →
                  </Link>
                </div>
              </div>
            ))}
          </div>
        </Panel>
      ) : null}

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
                  <span>{dataModeLabel}</span>
                </div>
                <div className="mt-4">
                  <h2 className="font-cal-sans text-2xl text-white sm:text-3xl">
                    Active Convoy <span className="text-red-500">Command Center</span>
                  </h2>
                  <p className="mt-1 max-w-lg text-xs text-stone-200 sm:text-sm">
                    {isEmptyFleet
                      ? 'No vehicles registered yet. Add vehicles progressively without requiring drivers or GPS upfront, or explore using isolated demonstration data.'
                      : `${summary.vehicles.moving} moving · ${summary.vehicles.withoutDriver ?? 0} awaiting driver · ${summary.vehicles.withoutGps ?? 0} without GPS · ${summary.trips.inProgress} running dispatches.`}
                  </p>
                </div>
              </ClipDiv>
            </div>

            <div className="grid grid-cols-2 gap-4 lg:col-span-5">
              <KpiCard
                label="Total Vehicles"
                value={summary.vehicles.total}
                hint={`${summary.vehicles.active} active · ${summary.vehicles.withoutDriver ?? 0} no driver · ${summary.vehicles.withoutGps ?? 0} no GPS`}
                tone="info"
              />
              <KpiCard
                label="Adaptive Trips"
                value={summary.trips.inProgress}
                hint={`${summary.trips.planned ?? summary.trips.plannedOrAssigned} planned · ${summary.trips.unassigned ?? 0} unassigned · ${summary.trips.delayed} delayed`}
                tone={summary.trips.delayed > 0 ? 'warning' : 'success'}
              />
              <KpiCard
                label="GPS & Freshness"
                value={summary.gps?.connectedDevices ?? 0}
                hint={`Connected · ${summary.gps?.unassignedDevices ?? 0} unmapped · ${summary.gps?.staleTelemetry ?? 0} stale · ${summary.gps?.disconnectedDevices ?? 0} offline`}
                tone={(summary.gps?.staleTelemetry ?? 0) > 0 ? 'warning' : 'neutral'}
              />
              <KpiCard
                label="Open Alerts"
                value={summary.alerts.open}
                hint={`${summary.alerts.critical} critical · ${summary.completeness?.regulatoryAlertsCount ?? 0} regulatory gaps`}
                tone={summary.alerts.open > 0 ? 'danger' : 'success'}
              />
            </div>
          </div>

          {/* Adaptive Operations Breakdown */}
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
            <Panel title="Vehicle Readiness">
              <dl className="space-y-1.5 text-xs text-stone-700">
                <div className="flex justify-between">
                  <dt>Active / Moving / Stopped</dt>
                  <dd className="font-semibold">
                    {summary.vehicles.active} / {summary.vehicles.moving} / {summary.vehicles.stopped}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Maintenance / Inactive</dt>
                  <dd className="font-semibold">
                    {summary.vehicles.maintenance} / {summary.vehicles.inactive}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Without Driver / Without GPS</dt>
                  <dd className="font-semibold text-amber-700">
                    {summary.vehicles.withoutDriver ?? 0} / {summary.vehicles.withoutGps ?? 0}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Stale GPS / Unavailable Loc.</dt>
                  <dd className="font-semibold text-rose-700">
                    {summary.vehicles.staleGps ?? 0} / {summary.vehicles.unavailableLocation ?? 0}
                  </dd>
                </div>
              </dl>
            </Panel>

            <Panel title="Driver Roster">
              <dl className="space-y-1.5 text-xs text-stone-700">
                <div className="flex justify-between">
                  <dt>Total / Available</dt>
                  <dd className="font-semibold">
                    {summary.drivers.total} / {summary.drivers.available}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Assigned to Vehicles</dt>
                  <dd className="font-semibold">{summary.drivers.assigned ?? 0}</dd>
                </div>
                <div className="flex justify-between">
                  <dt>Unassigned Drivers</dt>
                  <dd className="font-semibold text-amber-700">
                    {summary.drivers.unassigned ?? 0}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Incomplete Profiles</dt>
                  <dd className="font-semibold text-amber-700">
                    {summary.drivers.incompleteProfiles ?? 0}
                  </dd>
                </div>
              </dl>
            </Panel>

            <Panel title="Trip Lifecycle">
              <dl className="space-y-1.5 text-xs text-stone-700">
                <div className="flex justify-between">
                  <dt>Planned / Assigned</dt>
                  <dd className="font-semibold">
                    {summary.trips.planned ?? summary.trips.plannedOrAssigned} /{' '}
                    {summary.trips.assigned ?? 0}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Unassigned (Pending Res.)</dt>
                  <dd className="font-semibold text-amber-700">
                    {summary.trips.unassigned ?? 0}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Running / Delayed</dt>
                  <dd className="font-semibold">
                    {summary.trips.inProgress} / {summary.trips.delayed}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Completed / Cancelled</dt>
                  <dd className="font-semibold">
                    {summary.trips.completed} / {summary.trips.cancelled ?? 0}
                  </dd>
                </div>
              </dl>
            </Panel>

            <Panel
              title="GPS & Data Completeness"
              rightAction={
                <Link href="/inbox" className="text-xs font-semibold text-red-600 hover:underline">
                  Inbox →
                </Link>
              }
            >
              <dl className="space-y-1.5 text-xs text-stone-700">
                <div className="flex justify-between">
                  <dt>Connected / Disconnected</dt>
                  <dd className="font-semibold">
                    {summary.gps?.connectedDevices ?? 0} / {summary.gps?.disconnectedDevices ?? 0}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Unassigned GPS / Last-Known</dt>
                  <dd className="font-semibold text-amber-700">
                    {summary.gps?.unassignedDevices ?? 0} / {summary.gps?.lastKnownVehicles ?? 0}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Vehicles Without Location</dt>
                  <dd className="font-semibold">{summary.gps?.vehiclesWithoutLocation ?? 0}</dd>
                </div>
                <div className="flex justify-between">
                  <dt>Incomplete / Pending Verif.</dt>
                  <dd className="font-semibold">
                    {summary.completeness?.incompleteCount ?? 0} /{' '}
                    {summary.completeness?.pendingVerificationCount ?? 0}
                  </dd>
                </div>
              </dl>
            </Panel>
          </div>

          <div className="grid gap-6 lg:grid-cols-3">
            <div className="lg:col-span-2">
              {isEmptyFleet && live.length === 0 ? (
                <Panel title="Fleet Readiness">
                  <EmptyState
                    title="No vehicles registered yet"
                    description="Register vehicles manually or import a CSV / Excel roster to start dispatching trips, logging fuel & maintenance, or connecting GPS hardware."
                    action={
                      <div className="flex flex-wrap gap-2">
                        <Link
                          href="/vehicles"
                          className="rounded-xl bg-[#111111] px-4 py-2 text-xs font-semibold text-white hover:bg-red-500"
                        >
                          Add Vehicle
                        </Link>
                        <Link
                          href="/drivers"
                          className="rounded-xl border border-[#dcd7d0] bg-white px-4 py-2 text-xs font-semibold text-[#111111] hover:bg-stone-50"
                        >
                          Add Driver
                        </Link>
                        <Link
                          href="/imports"
                          className="rounded-xl border border-[#dcd7d0] bg-white px-4 py-2 text-xs font-semibold text-[#111111] hover:bg-stone-50"
                        >
                          Import Fleet Sheet
                        </Link>
                      </div>
                    }
                  />
                </Panel>
              ) : (
                <FleetMapPanel vehicles={live} />
              )}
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
                  const pct =
                    summary.vehicles.total === 0
                      ? 0
                      : Math.round((Number(count) / total) * 100);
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
                  title="No alerts currently available"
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
                  title="No trips available"
                  description="Create your first vehicle dispatch manually or plan trips before driver/vehicle assignment."
                  action={
                    <Link
                      href="/trips"
                      className="rounded-xl border border-[#dcd7d0] bg-white px-3.5 py-1.5 text-xs font-semibold text-[#111111] hover:bg-stone-50"
                    >
                      Create Trip
                    </Link>
                  }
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
                          {t.vehicleRegistration ? ` · ${t.vehicleRegistration}` : ' · Vehicle pending'}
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
