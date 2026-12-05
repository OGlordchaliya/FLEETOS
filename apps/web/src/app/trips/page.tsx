'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  PermissionCode,
  TripStatus,
  type DriverView,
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
          vehicleId,
          ...(driverId ? { driverId } : {}),
          origin,
          destination,
          plannedDeparture: new Date(plannedDeparture).toISOString(),
          expectedArrival: new Date(expectedArrival).toISOString(),
        },
      });
      setOrigin('');
      setDestination('');
      setNotice('Trip scheduled.');
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create trip.');
    }
  };

  const handleStatusChange = async (tripId: string, status: TripStatus) => {
    setError(null);
    try {
      await apiCall(`/trips/${tripId}/status`, {
        method: 'PATCH',
        body: { status },
      });
      setNotice(`Trip status updated to ${status}.`);
      await load();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Transition rejected by server.');
    }
  };

  const canWrite = hasPermission(PermissionCode.TRIPS_WRITE);
  if (loading) return <LoadingState label="Loading trips..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Trips"
        description="Dispatch trips and manage server-validated trip status transitions."
      />
      {error ? <ErrorBanner message={error} /> : null}
      {notice ? <SuccessBanner message={notice} /> : null}

      {canWrite ? (
        <Panel title="Dispatch New Trip">
          <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-3">
            <select
              required
              value={vehicleId}
              onChange={(e) => setVehicleId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Select Vehicle...</option>
              {vehicles.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.registrationNumber} — {v.name}
                </option>
              ))}
            </select>
            <select
              value={driverId}
              onChange={(e) => setDriverId(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="">Driver (optional)...</option>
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
              required
              value={plannedDeparture}
              onChange={(e) => setPlannedDeparture(e.target.value)}
              className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
            <div className="flex gap-2">
              <input
                type="datetime-local"
                required
                value={expectedArrival}
                onChange={(e) => setExpectedArrival(e.target.value)}
                className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
              <Button type="submit">Dispatch</Button>
            </div>
          </form>
        </Panel>
      ) : null}

      <Panel title={`Trips (${trips.length})`}>
        {trips.length === 0 ? (
          <EmptyState title="No trips recorded" description="Create a trip dispatch above." />
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-200 text-left text-sm">
              <thead className="bg-slate-50 text-xs font-semibold text-slate-600 uppercase">
                <tr>
                  <th className="px-4 py-3">Corridor</th>
                  <th className="px-4 py-3">Departure</th>
                  <th className="px-4 py-3">Status</th>
                  {canWrite ? <th className="px-4 py-3">Actions</th> : null}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {trips.map((t) => (
                  <tr key={t.id}>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      {t.origin} → {t.destination}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {new Date(t.plannedDeparture).toLocaleString()}
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge label={t.status} />
                    </td>
                    {canWrite ? (
                      <td className="px-4 py-3">
                        <div className="flex flex-wrap gap-1.5">
                          {t.status === TripStatus.PLANNED || t.status === TripStatus.ASSIGNED ? (
                            <Button
                              variant="secondary"
                              onClick={() => void handleStatusChange(t.id, TripStatus.IN_PROGRESS)}
                            >
                              Start
                            </Button>
                          ) : null}
                          {t.status === TripStatus.IN_PROGRESS || t.status === TripStatus.DELAYED ? (
                            <>
                              <Button
                                onClick={() => void handleStatusChange(t.id, TripStatus.COMPLETED)}
                              >
                                Complete
                              </Button>
                              {t.status === TripStatus.IN_PROGRESS ? (
                                <Button
                                  variant="secondary"
                                  onClick={() => void handleStatusChange(t.id, TripStatus.DELAYED)}
                                >
                                  Delay
                                </Button>
                              ) : null}
                            </>
                          ) : null}
                        </div>
                      </td>
                    ) : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}
