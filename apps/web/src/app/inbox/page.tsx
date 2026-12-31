'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  CompletenessIssueSeverity,
  DataOrigin,
  PermissionCode,
  type DemoDataStatusView,
  type DriverView,
  type InboxItemCategory,
  type InboxSortField,
  type UnassignedInboxView,
  type VehicleView,
} from '@fleetos/shared-types';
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

type InboxFilter = 'ALL' | InboxItemCategory;

export default function OperationsInboxPage() {
  const { apiCall, hasPermission } = useAuth();
  const [inbox, setInbox] = useState<UnassignedInboxView | null>(null);
  const [vehicles, setVehicles] = useState<VehicleView[]>([]);
  const [drivers, setDrivers] = useState<DriverView[]>([]);
  const [demoStatus, setDemoStatus] = useState<DemoDataStatusView | null>(null);
  const [filter, setFilter] = useState<InboxFilter>('ALL');
  const [page, setPage] = useState<number>(1);
  const [limit, setLimit] = useState<number>(50);
  const [search, setSearch] = useState<string>('');
  const [sortBy, setSortBy] = useState<InboxSortField>('severity');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('desc');

  const [selectedGpsVehicle, setSelectedGpsVehicle] = useState<Record<string, string>>({});
  const [reconcileFlags, setReconcileFlags] = useState<Record<string, boolean>>({});
  const [selectedVehicleDriver, setSelectedVehicleDriver] = useState<Record<string, string>>({});
  const [selectedTripVehicle, setSelectedTripVehicle] = useState<Record<string, string>>({});
  const [selectedTripDriver, setSelectedTripDriver] = useState<Record<string, string>>({});

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (page > 1) qs.set('page', String(page));
      if (limit !== 50) qs.set('limit', String(limit));
      if (filter !== 'ALL') qs.set('category', filter);
      if (search.trim()) qs.set('search', search.trim());
      if (sortBy !== 'severity') qs.set('sortBy', sortBy);
      if (sortOrder !== 'desc') qs.set('sortOrder', sortOrder);
      const inboxUrl = qs.toString() ? `/dashboard/inbox?${qs.toString()}` : '/dashboard/inbox';

      const [inboxData, vehData, drvData, demoData] = await Promise.all([
        apiCall<UnassignedInboxView>(inboxUrl),
        apiCall<VehicleView[]>('/vehicles').catch(() => []),
        apiCall<DriverView[]>('/drivers').catch(() => []),
        apiCall<DemoDataStatusView>('/demo-data/status').catch(() => null),
      ]);
      setInbox(inboxData);
      setVehicles(vehData);
      setDrivers(drvData);
      setDemoStatus(demoData);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load operations inbox.');
    } finally {
      setLoading(false);
    }
  }, [apiCall, filter, limit, page, search, sortBy, sortOrder]);

  useEffect(() => {
    void load();
  }, [load]);

  const canAssignVehicles = hasPermission(PermissionCode.VEHICLES_WRITE);
  const canManageIntegrations = hasPermission(PermissionCode.INTEGRATIONS_MANAGE);
  const canWriteTrips = hasPermission(PermissionCode.TRIPS_WRITE);
  const canManageOrg = hasPermission(PermissionCode.ORG_MANAGE);

  const filteredItems = useMemo(() => {
    if (!inbox) return [];
    if (inbox.pagination) return inbox.items;
    if (filter === 'ALL') return inbox.items;
    return inbox.items.filter((item) => item.category === filter);
  }, [filter, inbox]);

  const handleMapGps = async (deviceId: string) => {
    const vehicleId = selectedGpsVehicle[deviceId];
    if (!vehicleId) return;
    setError(null);
    setNotice(null);
    setBusyKey(`gps:${deviceId}`);
    try {
      await apiCall(`/gps/devices/${deviceId}/pair`, {
        method: 'POST',
        body: {
          vehicleId,
          reconcileUnassignedTelemetry: Boolean(reconcileFlags[deviceId]),
        },
      });
      setNotice('GPS device mapped to vehicle cleanly.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to map GPS device.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAssignVehicleDriver = async (vehicleId: string) => {
    const driverId = selectedVehicleDriver[vehicleId];
    if (!driverId) return;
    setError(null);
    setNotice(null);
    setBusyKey(`veh:${vehicleId}`);
    try {
      await apiCall(`/vehicles/${vehicleId}/assign-driver`, {
        method: 'POST',
        body: { driverId },
      });
      setNotice('Driver assigned to vehicle cleanly.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to assign driver.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAssignTrip = async (tripId: string, itemMetadata?: Record<string, string | number | boolean | null>) => {
    const vehicleId =
      selectedTripVehicle[tripId] ??
      (typeof itemMetadata?.vehicleId === 'string' ? itemMetadata.vehicleId : '');
    const driverId =
      selectedTripDriver[tripId] ??
      (typeof itemMetadata?.driverId === 'string' ? itemMetadata.driverId : '');
    if (!vehicleId && !driverId) return;

    setError(null);
    setNotice(null);
    setBusyKey(`trip:${tripId}`);
    try {
      await apiCall(`/trips/${tripId}/assign`, {
        method: 'PATCH',
        body: {
          ...(vehicleId ? { vehicleId } : {}),
          ...(driverId ? { driverId } : {}),
        },
      });
      setNotice('Trip resources updated cleanly.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update trip assignments.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleProvisionDemo = async () => {
    setError(null);
    setNotice(null);
    setBusyKey('demo:provision');
    try {
      await apiCall('/demo-data/provision', { method: 'POST' });
      setNotice('Isolated synthetic demonstration fleet created (DataOrigin=DEMONSTRATION).');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to provision demonstration data.');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCleanupDemo = async () => {
    setError(null);
    setNotice(null);
    setBusyKey('demo:cleanup');
    try {
      await apiCall('/demo-data', { method: 'DELETE' });
      setNotice('Synthetic demonstration data removed safely; production customer data preserved.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to remove demonstration data.');
    } finally {
      setBusyKey(null);
    }
  };

  if (loading) return <LoadingState label="Scanning unassigned fleet assets and pending profiles..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Operations Inbox"
        description="Resolve unmapped GPS devices, driverless vehicles, planned trips without resources, and incomplete compliance profiles."
        actions={
          <Button variant="secondary" onClick={() => void load()}>
            Refresh Inbox
          </Button>
        }
      />

      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {demoStatus?.hasDemoData ? (
        <InfoBanner message={demoStatus.notice} />
      ) : null}

      {inbox ? (
        <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <KpiCard label="Total Pending" value={inbox.totals.all} tone="info" />
          <KpiCard label="Unmapped GPS" value={inbox.totals.unmappedGpsDevices} tone="warning" />
          <KpiCard label="Vehicles No Driver" value={inbox.totals.vehiclesWithoutDriver} tone="warning" />
          <KpiCard label="Vehicles No GPS" value={inbox.totals.vehiclesWithoutGps} tone="neutral" />
          <KpiCard label="Unassigned Trips" value={inbox.totals.unassignedTrips} tone="warning" />
          <KpiCard
            label="Regulatory Risks"
            value={inbox.totals.regulatoryRisks}
            tone={inbox.totals.regulatoryRisks > 0 ? 'danger' : 'success'}
          />
        </div>
      ) : null}

      {canManageOrg ? (
        <Panel
          title="Isolated Demonstration Mode"
          subtitle="Provision a labeled synthetic fleet for demos and safely purge only DataOrigin=DEMONSTRATION records at any time."
          rightAction={
            <div className="flex flex-wrap gap-2">
              {demoStatus?.hasDemoData ? (
                <Button
                  variant="danger"
                  disabled={busyKey === 'demo:cleanup'}
                  onClick={() => void handleCleanupDemo()}
                >
                  {busyKey === 'demo:cleanup' ? 'Clearing Demo Data...' : 'Clear Demo Data Only'}
                </Button>
              ) : (
                <Button
                  variant="secondary"
                  disabled={busyKey === 'demo:provision'}
                  onClick={() => void handleProvisionDemo()}
                >
                  {busyKey === 'demo:provision' ? 'Provisioning Demo...' : 'Load Isolated Demo Fleet'}
                </Button>
              )}
            </div>
          }
        >
          <p className="text-xs text-stone-600">
            Demo records are explicitly labeled <code>DEMO</code> and use synthetic telemetry (`isSimulated=true`). Production customer accounts never receive demo records automatically, and cleanup deletes strictly demonstration rows.
          </p>
        </Panel>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {(
          [
            ['ALL', `All (${inbox?.totals.all ?? 0})`],
            ['UNMAPPED_GPS', `Unmapped GPS (${inbox?.totals.unmappedGpsDevices ?? 0})`],
            ['VEHICLE_WITHOUT_DRIVER', `Vehicles No Driver (${inbox?.totals.vehiclesWithoutDriver ?? 0})`],
            ['VEHICLE_WITHOUT_GPS', `Vehicles No GPS (${inbox?.totals.vehiclesWithoutGps ?? 0})`],
            ['DRIVER_UNASSIGNED', `Unassigned Drivers (${inbox?.totals.unassignedDrivers ?? 0})`],
            ['TRIP_UNASSIGNED', `Unassigned Trips (${inbox?.totals.unassignedTrips ?? 0})`],
            ['INCOMPLETE_RECORD', `Incomplete / Regulatory (${inbox?.totals.incompleteProfiles ?? 0})`],
          ] as const
        ).map(([key, label]) => (
          <Button
            key={key}
            variant={filter === key ? 'primary' : 'secondary'}
            onClick={() => {
              setFilter(key);
              setPage(1);
            }}
          >
            {label}
          </Button>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-stone-200 bg-white p-3">
        <input
          type="search"
          aria-label="Search inbox items"
          placeholder="Search vehicles, drivers, devices, or trips..."
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setPage(1);
          }}
          className="min-w-0 flex-1 rounded-lg border border-stone-300 px-3 py-1.5 text-xs"
        />
        <select
          aria-label="Sort inbox by"
          value={sortBy}
          onChange={(e) => {
            setSortBy(e.target.value as InboxSortField);
            setPage(1);
          }}
          className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value="severity">Sort: Severity</option>
          <option value="title">Sort: Title</option>
          <option value="category">Sort: Category</option>
          <option value="entityType">Sort: Entity Type</option>
          <option value="dataOrigin">Sort: Data Origin</option>
        </select>
        <select
          aria-label="Sort order"
          value={sortOrder}
          onChange={(e) => {
            setSortOrder(e.target.value as 'asc' | 'desc');
            setPage(1);
          }}
          className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value="desc">Descending</option>
          <option value="asc">Ascending</option>
        </select>
        <select
          aria-label="Items per page"
          value={limit}
          onChange={(e) => {
            setLimit(Number(e.target.value));
            setPage(1);
          }}
          className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
        >
          <option value={10}>10 / page</option>
          <option value={25}>25 / page</option>
          <option value={50}>50 / page</option>
          <option value={100}>100 / page</option>
        </select>
      </div>

      <Panel
        title={`Action Queue (${inbox?.pagination?.filteredItems ?? filteredItems.length})`}
        subtitle={
          inbox?.pagination
            ? `Page ${inbox.pagination.page} of ${inbox.pagination.totalPages} · ${inbox.pagination.filteredItems} matching records (${inbox.pagination.totalItems} total across fleet)`
            : undefined
        }
      >
        {filteredItems.length === 0 ? (
          <EmptyState
            title="No unassigned assets or pending actions"
            description="Your vehicles, drivers, GPS devices, and active trips are paired and up to date."
          />
        ) : (
          <ul className="divide-y divide-stone-100 text-sm">
            {filteredItems.map((item) => (
              <li
                key={item.id}
                className="flex flex-col gap-3 py-4 lg:flex-row lg:items-center lg:justify-between"
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-[#111111]">{item.title}</span>
                    <StatusBadge
                      label={item.status}
                      tone={
                        item.severity === CompletenessIssueSeverity.REGULATORY_RISK
                          ? 'danger'
                          : item.severity === CompletenessIssueSeverity.OPERATIONAL_WARNING
                            ? 'warning'
                            : 'info'
                      }
                    />
                    <StatusBadge label={item.category} tone="neutral" />
                    {item.dataOrigin === DataOrigin.DEMONSTRATION ? (
                      <StatusBadge label="DEMO" tone="warning" />
                    ) : null}
                  </div>
                  <p className="text-xs text-stone-600">{item.message}</p>
                  <p className="text-xs text-stone-500">{item.subtitle}</p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {item.category === 'UNMAPPED_GPS' && canManageIntegrations && vehicles.length > 0 ? (
                    <>
                      <select
                        aria-label={`Select vehicle for ${item.title}`}
                        value={selectedGpsVehicle[item.entityId] ?? ''}
                        onChange={(e) =>
                          setSelectedGpsVehicle((prev) => ({
                            ...prev,
                            [item.entityId]: e.target.value,
                          }))
                        }
                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <option value="">Select Vehicle...</option>
                        {vehicles
                          .filter((v) => (v.dataOrigin ?? DataOrigin.PRODUCTION) === item.dataOrigin)
                          .map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.registrationNumber} — {v.name}
                            </option>
                          ))}
                      </select>
                      <label className="flex items-center gap-1 text-xs text-stone-600">
                        <input
                          type="checkbox"
                          checked={Boolean(reconcileFlags[item.entityId])}
                          onChange={(e) =>
                            setReconcileFlags((prev) => ({
                              ...prev,
                              [item.entityId]: e.target.checked,
                            }))
                          }
                        />
                        Reconcile pings
                      </label>
                      <Button
                        disabled={
                          !selectedGpsVehicle[item.entityId] ||
                          busyKey === `gps:${item.entityId}`
                        }
                        onClick={() => void handleMapGps(item.entityId)}
                      >
                        {busyKey === `gps:${item.entityId}` ? 'Mapping...' : 'Map GPS'}
                      </Button>
                    </>
                  ) : item.category === 'VEHICLE_WITHOUT_DRIVER' && canAssignVehicles && drivers.length > 0 ? (
                    <>
                      <select
                        aria-label={`Select driver for ${item.title}`}
                        value={selectedVehicleDriver[item.entityId] ?? ''}
                        onChange={(e) =>
                          setSelectedVehicleDriver((prev) => ({
                            ...prev,
                            [item.entityId]: e.target.value,
                          }))
                        }
                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <option value="">Select Driver...</option>
                        {drivers.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.fullName} ({d.employeeId})
                          </option>
                        ))}
                      </select>
                      <Button
                        disabled={
                          !selectedVehicleDriver[item.entityId] ||
                          busyKey === `veh:${item.entityId}`
                        }
                        onClick={() => void handleAssignVehicleDriver(item.entityId)}
                      >
                        {busyKey === `veh:${item.entityId}` ? 'Assigning...' : 'Assign Driver'}
                      </Button>
                    </>
                  ) : item.category === 'TRIP_UNASSIGNED' && canWriteTrips ? (
                    <>
                      <select
                        aria-label={`Select vehicle for trip ${item.entityId}`}
                        value={
                          selectedTripVehicle[item.entityId] ??
                          (typeof item.metadata?.vehicleId === 'string'
                            ? item.metadata.vehicleId
                            : '')
                        }
                        onChange={(e) =>
                          setSelectedTripVehicle((prev) => ({
                            ...prev,
                            [item.entityId]: e.target.value,
                          }))
                        }
                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <option value="">Vehicle...</option>
                        {vehicles.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.registrationNumber}
                          </option>
                        ))}
                      </select>
                      <select
                        aria-label={`Select driver for trip ${item.entityId}`}
                        value={
                          selectedTripDriver[item.entityId] ??
                          (typeof item.metadata?.driverId === 'string'
                            ? item.metadata.driverId
                            : '')
                        }
                        onChange={(e) =>
                          setSelectedTripDriver((prev) => ({
                            ...prev,
                            [item.entityId]: e.target.value,
                          }))
                        }
                        className="rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-xs"
                      >
                        <option value="">Driver...</option>
                        {drivers.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.fullName}
                          </option>
                        ))}
                      </select>
                      <Button
                        disabled={busyKey === `trip:${item.entityId}`}
                        onClick={() => void handleAssignTrip(item.entityId, item.metadata)}
                      >
                        {busyKey === `trip:${item.entityId}` ? 'Saving...' : 'Assign Trip'}
                      </Button>
                    </>
                  ) : null}

                  <Link
                    href={item.actionHref}
                    className="rounded-xl border border-[#dcd7d0] bg-white px-3 py-1.5 text-xs font-semibold text-[#111111] hover:bg-stone-50"
                  >
                    {item.actionLabel} →
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
        {inbox?.pagination && inbox.pagination.totalPages > 1 ? (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-stone-200 pt-3 text-xs text-stone-600">
            <span>
              Showing page <strong>{inbox.pagination.page}</strong> of{' '}
              <strong>{inbox.pagination.totalPages}</strong> ({inbox.pagination.filteredItems} items)
            </span>
            <div className="flex gap-2">
              <Button
                variant="secondary"
                disabled={!inbox.pagination.hasPrevPage}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <Button
                variant="secondary"
                disabled={!inbox.pagination.hasNextPage}
                onClick={() => setPage((p) => p + 1)}
              >
                Next
              </Button>
            </div>
          </div>
        ) : null}
      </Panel>
    </div>
  );
}
