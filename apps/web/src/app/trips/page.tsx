'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  CompletenessStatus,
  DataOrigin,
  PermissionCode,
  TripStatus,
  type DriverView,
  type TripEventView,
  type TripView,
  type VehicleView,
} from '@fleetos/shared-types';
import {
  Button,
  EmptyState,
  ErrorBanner,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
  SuccessBanner,
} from '@/components/ui/DesignSystem';
import { ApiClientError } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function TripsPage() {
  const { apiCall, hasPermission } = useAuth();
  const [trips, setTrips] = useState<TripView[]>([]);
  const [vehicles, setVehicles] = useState<VehicleView[]>([]);
  const [drivers, setDrivers] = useState<DriverView[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [vehicleId, setVehicleId] = useState('');
  const [driverId, setDriverId] = useState('');
  const [origin, setOrigin] = useState('');
  const [destination, setDestination] = useState('');
  const [plannedDeparture, setPlannedDeparture] = useState('');
  const [expectedArrival, setExpectedArrival] = useState('');

  const [assigningTripId, setAssigningTripId] = useState<string | null>(null);
  const [assignVehicleId, setAssignVehicleId] = useState('');
  const [assignDriverId, setAssignDriverId] = useState('');
  const [assignExpectedVersion, setAssignExpectedVersion] = useState<number | undefined>(undefined);

  const [eventsTripId, setEventsTripId] = useState<string | null>(null);
  const [tripEvents, setTripEvents] = useState<TripEventView[]>([]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [t, v, d] = await Promise.all([
        apiCall<TripView[]>('/trips'),
        apiCall<VehicleView[]>('/vehicles').catch(() => []),
        apiCall<DriverView[]>('/drivers').catch(() => []),
      ]);
      setTrips(t);
      setVehicles(v);
      setDrivers(d);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load trips.');
    } finally {
      setLoading(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiCall('/trips', {
        method: 'POST',
        body: {
          ...(vehicleId ? { vehicleId } : {}),
          ...(driverId ? { driverId } : {}),
          origin,
          destination,
          plannedDeparture: new Date(plannedDeparture).toISOString(),
          expectedArrival: new Date(expectedArrival).toISOString(),
        },
      });
      setOrigin('');
      setDestination('');
      setVehicleId('');
      setDriverId('');
      setNotice(
        vehicleId && driverId
          ? 'Trip assigned and scheduled cleanly.'
          : 'Trip planned cleanly — assign vehicle and driver whenever ready before dispatch.',
      );
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create trip.');
    }
  };

  const handleAssignSubmit = async (e: React.FormEvent, tripId: string) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiCall(`/trips/${tripId}/assign`, {
        method: 'PATCH',
        body: {
          vehicleId: assignVehicleId || null,
          driverId: assignDriverId || null,
          ...(assignExpectedVersion !== undefined ? { expectedVersion: assignExpectedVersion } : {}),
        },
      });
      setAssigningTripId(null);
      setAssignExpectedVersion(undefined);
      setNotice('Trip resources updated cleanly.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update trip assignments.');
    }
  };

  const handleStatusChange = async (trip: TripView, status: TripStatus) => {
    setError(null);
    try {
      await apiCall(`/trips/${trip.id}/status`, {
        method: 'PATCH',
        body: {
          status,
          ...(trip.version !== undefined ? { expectedVersion: trip.version } : {}),
        },
      });
      setNotice(`Trip status updated to ${status}.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Transition rejected by server.');
    }
  };

  const handleToggleEvents = async (tripId: string) => {
    if (eventsTripId === tripId) {
      setEventsTripId(null);
      setTripEvents([]);
      return;
    }
    try {
      const events = await apiCall<TripEventView[]>(`/trips/${tripId}/events`);
      setEventsTripId(tripId);
      setTripEvents(events);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load trip history.');
    }
  };

  const canWrite = hasPermission(PermissionCode.TRIPS_WRITE);
  const canSelfUpdate = hasPermission(PermissionCode.TRIPS_SELF_UPDATE);
  if (loading) return <LoadingState label="Loading trips..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Trips"
        description="Plan trips flexibly with optional vehicle & driver initially, assign/reassign resources anytime, and enforce dispatch readiness before execution."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {canWrite ? (
        <Panel
          title="Plan or Dispatch Trip"
          subtitle="Vehicle and Driver are optional during PLANNED stage; both must be assigned before starting execution."
        >
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-3">
            <select
              aria-label="Trip vehicle (optional)"
              value={vehicleId}
              onChange={(e) => setVehicleId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Vehicle (optional during planning)...</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.registrationNumber} — {v.name}
                </option>
              ))}
            </select>
            <select
              aria-label="Trip driver (optional)"
              value={driverId}
              onChange={(e) => setDriverId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Driver (optional during planning)...</option>
              {drivers.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.fullName}
                </option>
              ))}
            </select>
            <input
              required
              placeholder="Origin"
              value={origin}
              onChange={(e) => setOrigin(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              required
              placeholder="Destination"
              value={destination}
              onChange={(e) => setDestination(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <input
              type="datetime-local"
              aria-label="Planned departure"
              required
              value={plannedDeparture}
              onChange={(e) => setPlannedDeparture(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="flex gap-2">
              <input
                type="datetime-local"
                aria-label="Expected arrival"
                required
                value={expectedArrival}
                onChange={(e) => setExpectedArrival(e.target.value)}
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <Button type="submit">
                {vehicleId && driverId ? 'Dispatch' : 'Plan Trip'}
              </Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel title={`Trips (${trips.length})`}>
        {trips.length === 0 ? (
          <EmptyState title="No trips recorded" description="Plan or dispatch a trip above." />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600 uppercase">
                <tr>
                  <th className="px-4 py-3">Corridor</th>
                  <th className="px-4 py-3">Assigned Resources</th>
                  <th className="px-4 py-3">Departure</th>
                  <th className="px-4 py-3">Status & Readiness</th>
                  {canWrite || canSelfUpdate ? <th className="px-4 py-3">Actions</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {trips.map((t) => {
                  const missingPrereqs = !t.vehicleId || !t.driverId;
                  return (
                    <React.Fragment key={t.id}>
                      <tr>
                        <td className="px-4 py-3 font-medium text-slate-900">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>
                              {t.origin} → {t.destination}
                            </span>
                            {t.dataOrigin === DataOrigin.DEMONSTRATION ? (
                              <StatusBadge label="DEMO" tone="warning" />
                            ) : null}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-700">
                          <p>
                            Vehicle:{' '}
                            <strong>{t.vehicleRegistration ?? 'Pending assignment'}</strong>
                          </p>
                          <p>
                            Driver:{' '}
                            <strong>{t.driverName ?? 'Pending assignment'}</strong>
                          </p>
                        </td>
                        <td className="px-4 py-3 text-slate-600">
                          {new Date(t.plannedDeparture).toLocaleString()}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1">
                            <StatusBadge label={t.status} />
                            {t.completeness &&
                            t.completeness.status !== CompletenessStatus.COMPLETE &&
                            (t.status === TripStatus.PLANNED ||
                              t.status === TripStatus.ASSIGNED) ? (
                              <StatusBadge label={t.completeness.status} tone="warning" />
                            ) : null}
                          </div>
                          {t.completeness &&
                          t.completeness.status !== CompletenessStatus.COMPLETE &&
                          t.status === TripStatus.PLANNED ? (
                            <p className="mt-1 text-xs text-amber-700">
                              {t.completeness.summaryMessage}
                            </p>
                          ) : null}
                        </td>
                        {canWrite || canSelfUpdate ? (
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap gap-1.5">
                              {canWrite &&
                              (t.status === TripStatus.PLANNED ||
                                t.status === TripStatus.ASSIGNED ||
                                t.status === TripStatus.DELAYED) ? (
                                <Button
                                  variant="secondary"
                                  onClick={() => {
                                    setAssigningTripId(t.id);
                                    setAssignVehicleId(t.vehicleId ?? '');
                                    setAssignDriverId(t.driverId ?? '');
                                    setAssignExpectedVersion(t.version);
                                  }}
                                >
                                  Assign
                                </Button>
                              ) : null}

                              {(t.status === TripStatus.PLANNED ||
                                t.status === TripStatus.ASSIGNED) ? (
                                <Button
                                  variant="secondary"
                                  disabled={missingPrereqs}
                                  onClick={() =>
                                    void handleStatusChange(t, TripStatus.IN_PROGRESS)
                                  }
                                >
                                  Start
                                </Button>
                              ) : null}

                              {(t.status === TripStatus.IN_PROGRESS ||
                                t.status === TripStatus.DELAYED) ? (
                                <>
                                  <Button
                                    onClick={() =>
                                      void handleStatusChange(t, TripStatus.COMPLETED)
                                    }
                                  >
                                    Complete
                                  </Button>
                                  {t.status === TripStatus.IN_PROGRESS ? (
                                    <Button
                                      variant="secondary"
                                      onClick={() =>
                                        void handleStatusChange(t, TripStatus.DELAYED)
                                      }
                                    >
                                      Delay
                                    </Button>
                                  ) : null}
                                </>
                              ) : null}

                              {canWrite &&
                              t.status !== TripStatus.COMPLETED &&
                              t.status !== TripStatus.CANCELLED ? (
                                <Button
                                  variant="danger"
                                  onClick={() =>
                                    void handleStatusChange(t, TripStatus.CANCELLED)
                                  }
                                >
                                  Cancel
                                </Button>
                              ) : null}

                              <Button
                                variant="secondary"
                                onClick={() => void handleToggleEvents(t.id)}
                              >
                                History
                              </Button>
                            </div>
                          </td>
                        ) : null}
                      </tr>

                      {assigningTripId === t.id ? (
                        <tr className="bg-slate-50">
                          <td colSpan={5} className="px-4 py-3">
                            <form
                              onSubmit={(e) => void handleAssignSubmit(e, t.id)}
                              className="flex flex-wrap items-center gap-2"
                            >
                              <select
                                aria-label="Assign vehicle to trip"
                                value={assignVehicleId}
                                onChange={(e) => setAssignVehicleId(e.target.value)}
                                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              >
                                <option value="">Unassigned Vehicle</option>
                                {vehicles.map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.registrationNumber} — {v.name}
                                  </option>
                                ))}
                              </select>
                              <select
                                aria-label="Assign driver to trip"
                                value={assignDriverId}
                                onChange={(e) => setAssignDriverId(e.target.value)}
                                className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                              >
                                <option value="">Unassigned Driver</option>
                                {drivers.map((d) => (
                                  <option key={d.id} value={d.id}>
                                    {d.fullName} ({d.employeeId})
                                  </option>
                                ))}
                              </select>
                              <Button type="submit">Save Assignment</Button>
                              <Button
                                variant="secondary"
                                onClick={() => setAssigningTripId(null)}
                              >
                                Cancel
                              </Button>
                            </form>
                          </td>
                        </tr>
                      ) : null}

                      {eventsTripId === t.id ? (
                        <tr className="bg-stone-50">
                          <td colSpan={5} className="px-4 py-3 text-xs">
                            <p className="font-semibold text-stone-800">
                              Trip Lifecycle & Assignment History ({tripEvents.length})
                            </p>
                            {tripEvents.length === 0 ? (
                              <p className="mt-1 text-stone-500">No recorded events.</p>
                            ) : (
                              <ul className="mt-1.5 space-y-1">
                                {tripEvents.map((ev) => (
                                  <li key={ev.id} className="text-stone-700">
                                    <strong>{ev.eventType}</strong> ·{' '}
                                    {new Date(ev.occurredAt).toLocaleString()}
                                    {ev.notes ? ` — ${ev.notes}` : ''}
                                  </li>
                                ))}
                              </ul>
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
