'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { io } from 'socket.io-client';
import type {
  GeofenceView,
  LiveVehicleTrackingView,
  NormalizedTelemetry,
} from '@fleetos/shared-types';
import { FleetMapPanel } from '@/components/map/FleetMapPanel';
import {
  Button,
  EmptyState,
  ErrorBanner,
  LoadingState,
  PageHeader,
  Panel,
  StatusBadge,
} from '@/components/ui/DesignSystem';
import { ApiClientError, WS_BASE_URL } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';

export default function LiveTrackingPage() {
  const { apiCall, session } = useAuth();
  const [vehicles, setVehicles] = useState<LiveVehicleTrackingView[]>([]);
  const [geofences, setGeofences] = useState<GeofenceView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [history, setHistory] = useState<NormalizedTelemetry[]>([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [wsConnected, setWsConnected] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadSnapshot = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [liveData, gfData] = await Promise.all([
        apiCall<LiveVehicleTrackingView[]>('/gps/live'),
        apiCall<GeofenceView[]>('/geofences').catch(() => []),
      ]);
      setVehicles(liveData);
      setGeofences(gfData);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load live GPS tracking.');
    } finally {
      setLoading(false);
    }
  }, [apiCall]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    if (!session?.accessToken) return;
    const socket = io(`${WS_BASE_URL}/telemetry`, {
      auth: { token: session.accessToken },
      transports: ['websocket', 'polling'],
    });

    socket.on('connect', () => setWsConnected(true));
    socket.on('disconnect', () => setWsConnected(false));
    socket.on('telemetry:update', (update: NormalizedTelemetry) => {
      setVehicles((prev) =>
        prev.map((item) =>
          item.vehicleId === update.vehicleId
            ? {
                ...item,
                telemetry: update,
                lastUpdatedAt: update.recordedAt,
                connectionStatus: update.connectionStatus,
                isSimulated: update.isSimulated,
                dataSource: update.dataSource,
              }
            : item,
        ),
      );
    });

    return () => {
      socket.disconnect();
    };
  }, [session?.accessToken]);

  useEffect(() => {
    if (!selectedId) {
      setHistory([]);
      return;
    }
    void apiCall<NormalizedTelemetry[]>(`/gps/vehicles/${selectedId}/history?limit=20`)
      .then(setHistory)
      .catch(() => setHistory([]));
  }, [apiCall, selectedId]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return vehicles.filter((v) => {
      if (statusFilter !== 'ALL' && v.connectionStatus !== statusFilter) return false;
      if (!q) return true;
      return (
        v.registrationNumber.toLowerCase().includes(q) ||
        v.vehicleName.toLowerCase().includes(q)
      );
    });
  }, [search, statusFilter, vehicles]);

  const selectedVehicle = vehicles.find((v) => v.vehicleId === selectedId) ?? null;

  if (loading) return <LoadingState label="Loading live GPS telemetry..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live GPS Tracking"
        description="Telemetry normalized from authorized GPS devices or clearly tagged development simulator."
        actions={
          <div className="flex items-center gap-2">
            <StatusBadge
              label={wsConnected ? 'WebSocket Connected' : 'Polling Fallback'}
              tone={wsConnected ? 'success' : 'warning'}
            />
            <Button variant="secondary" onClick={() => void loadSnapshot()}>
              Refresh
            </Button>
          </div>
        }
      />

      {error ? <ErrorBanner message={error} /> : null}

      <div className="flex flex-wrap gap-3">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search vehicle name or registration..."
          className="w-full max-w-xs rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
        >
          <option value="ALL">All connection states</option>
          <option value="ONLINE">ONLINE</option>
          <option value="STALE">STALE</option>
          <option value="OFFLINE">OFFLINE</option>
          <option value="UNCONFIGURED">UNCONFIGURED</option>
        </select>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2">
          <FleetMapPanel
            vehicles={filtered}
            geofences={geofences}
            selectedVehicleId={selectedId}
            onSelectVehicle={setSelectedId}
          />
        </div>

        <Panel title="Vehicle Telemetry Panel" subtitle="Select a vehicle for movement history">
          {selectedVehicle ? (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <strong className="text-sm text-slate-900">
                  {selectedVehicle.registrationNumber}
                </strong>
                <StatusBadge label={selectedVehicle.connectionStatus} />
              </div>
              {selectedVehicle.isSimulated ? (
                <StatusBadge label="SIMULATED GPS DATA" tone="warning" />
              ) : null}
              {selectedVehicle.telemetry ? (
                <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-slate-700">
                  <p>
                    Coords: {selectedVehicle.telemetry.latitude.toFixed(5)},{' '}
                    {selectedVehicle.telemetry.longitude.toFixed(5)}
                  </p>
                  <p>Speed: {selectedVehicle.telemetry.speedKmh} km/h</p>
                  <p>Source: {selectedVehicle.telemetry.dataSource}</p>
                  <p>
                    Updated: {new Date(selectedVehicle.telemetry.recordedAt).toLocaleString()}
                  </p>
                </div>
              ) : (
                <p className="text-slate-500">No GPS fix received yet.</p>
              )}

              <div>
                <h3 className="font-semibold text-slate-800">Recent Points ({history.length})</h3>
                <ul className="mt-1.5 max-h-40 space-y-1 overflow-y-auto text-[11px] text-slate-600">
                  {history.map((h) => (
                    <li key={h.recordedAt} className="flex justify-between border-b border-slate-100 py-1">
                      <span>
                        {h.latitude.toFixed(4)}, {h.longitude.toFixed(4)}
                      </span>
                      <span>{h.speedKmh} km/h</span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          ) : filtered.length === 0 ? (
            <EmptyState
              title="No matching vehicles"
              description="Adjust your search filter or register vehicles first."
            />
          ) : (
            <ul className="divide-y divide-slate-100 text-xs">
              {filtered.map((v) => (
                <li
                  key={v.vehicleId}
                  onClick={() => setSelectedId(v.vehicleId)}
                  className="flex cursor-pointer items-center justify-between py-2.5 hover:bg-slate-50"
                >
                  <div>
                    <p className="font-semibold text-slate-900">{v.registrationNumber}</p>
                    <p className="text-slate-500">{v.vehicleName}</p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {v.isSimulated ? <StatusBadge label="SIMULATED" tone="warning" /> : null}
                    <StatusBadge label={v.connectionStatus} />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
    </div>
  );
}
