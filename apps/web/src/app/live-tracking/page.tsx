'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io } from 'socket.io-client';
import type {
  GeofenceView,
  LiveVehicleTrackingView,
  NormalizedTelemetry,
  VehicleRoutePlaybackResponse,
} from '@fleetos/shared-types';
import { FleetMapPanel, type ViewportBounds } from '@/components/map/FleetMapPanel';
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
import { applyRealtimeTelemetryUpdate } from '@/lib/telemetry-state';

export default function LiveTrackingPage() {
  const { apiCall, session } = useAuth();
  const [vehicles, setVehicles] = useState<LiveVehicleTrackingView[]>([]);
  const [geofences, setGeofences] = useState<GeofenceView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [wsStatus, setWsStatus] = useState<'connected' | 'reconnecting' | 'disconnected'>('disconnected');
  const [viewportMode, setViewportMode] = useState(false);
  const [viewportBounds, setViewportBounds] = useState<ViewportBounds | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Route playback state
  const [fromInput, setFromInput] = useState('');
  const [toInput, setToInput] = useState('');
  const [playback, setPlayback] = useState<VehicleRoutePlaybackResponse | null>(null);
  const [playbackLoading, setPlaybackLoading] = useState(false);
  const [playbackIndex, setPlaybackIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackSpeed, setPlaybackSpeed] = useState<1 | 2 | 4>(1);

  const hasConnectedOnceRef = useRef(false);

  const loadSnapshot = useCallback(
    async (options?: { silent?: boolean; bounds?: ViewportBounds | null }) => {
      if (!options?.silent) setLoading(true);
      setError(null);
      try {
        const useBounds = viewportMode && (options?.bounds ?? viewportBounds);
        const livePath = useBounds
          ? `/gps/spatial/viewport?west=${useBounds.west}&south=${useBounds.south}&east=${useBounds.east}&north=${useBounds.north}&limit=300`
          : '/gps/live';

        const [liveData, gfData] = await Promise.all([
          apiCall<LiveVehicleTrackingView[]>(livePath),
          apiCall<GeofenceView[]>('/geofences').catch(() => []),
        ]);
        setVehicles(liveData);
        setGeofences(gfData);
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : 'Unable to load live GPS tracking.');
      } finally {
        if (!options?.silent) setLoading(false);
      }
    },
    [apiCall, viewportBounds, viewportMode],
  );

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  // Authenticated Socket.IO live updates with reconnect rehydration and out-of-order guard
  useEffect(() => {
    if (!session?.accessToken) return;
    const socket = io(`${WS_BASE_URL}/telemetry`, {
      auth: { token: session.accessToken },
      transports: ['websocket', 'polling'],
      reconnection: true,
    });

    socket.on('connect', () => {
      setWsStatus('connected');
      socket.emit('telemetry:subscribe', {
        organizationId: session.activeOrganization.id,
      });
      if (hasConnectedOnceRef.current) {
        void loadSnapshot({ silent: true });
      }
      hasConnectedOnceRef.current = true;
    });

    socket.on('disconnect', () => {
      setWsStatus('disconnected');
    });

    socket.io.on('reconnect_attempt', () => {
      setWsStatus('reconnecting');
    });

    socket.on('telemetry:update', (update: NormalizedTelemetry) => {
      setVehicles((prev) => applyRealtimeTelemetryUpdate(prev, update));
    });

    return () => {
      socket.disconnect();
    };
  }, [loadSnapshot, session?.accessToken, session?.activeOrganization.id]);

  const loadPlayback = useCallback(
    async (vehicleId: string, cursorRecordedAt?: string) => {
      setPlaybackLoading(true);
      try {
        const params = new URLSearchParams({ limit: '300' });
        if (fromInput) {
          const d = new Date(fromInput);
          if (!Number.isNaN(d.getTime())) params.set('from', d.toISOString());
        }
        if (toInput) {
          const d = new Date(toInput);
          if (!Number.isNaN(d.getTime())) params.set('to', d.toISOString());
        }
        if (cursorRecordedAt) {
          params.set('cursorRecordedAt', cursorRecordedAt);
        }

        const res = await apiCall<VehicleRoutePlaybackResponse>(
          `/gps/vehicles/${vehicleId}/playback?${params.toString()}`,
        );

        setPlayback((prev) => {
          if (cursorRecordedAt && prev && prev.vehicleId === vehicleId) {
            const merged = [...prev.points, ...res.points];
            return {
              vehicleId,
              points: merged,
              nextCursor: res.nextCursor,
              summary: {
                pointCount: merged.length,
                distanceMeters: Math.round((prev.summary.distanceMeters + res.summary.distanceMeters) * 100) / 100,
                startedAt: merged[0]?.recordedAt ?? null,
                endedAt: merged[merged.length - 1]?.recordedAt ?? null,
                maxSpeedKmh: Math.max(prev.summary.maxSpeedKmh, res.summary.maxSpeedKmh),
                containsSimulated: prev.summary.containsSimulated || res.summary.containsSimulated,
              },
            };
          }
          setPlaybackIndex(0);
          setIsPlaying(false);
          return res;
        });
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : 'Unable to load route playback.');
      } finally {
        setPlaybackLoading(false);
      }
    },
    [apiCall, fromInput, toInput],
  );

  useEffect(() => {
    if (!selectedId) {
      setPlayback(null);
      setIsPlaying(false);
      setPlaybackIndex(0);
      return;
    }
    void loadPlayback(selectedId);
  }, [loadPlayback, selectedId]);

  useEffect(() => {
    if (!isPlaying || !playback || playback.points.length <= 1) return;
    const intervalMs = Math.max(180, Math.round(900 / playbackSpeed));
    const timer = window.setInterval(() => {
      setPlaybackIndex((idx) => {
        if (idx >= playback.points.length - 1) {
          setIsPlaying(false);
          return idx;
        }
        return idx + 1;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [isPlaying, playback, playbackSpeed]);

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
  const activePlaybackPoint =
    playback && playback.points.length > 0
      ? (playback.points[Math.min(playbackIndex, playback.points.length - 1)] ?? null)
      : null;

  if (loading) return <LoadingState label="Loading live GPS telemetry..." />;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live GPS Tracking & Route Playback"
        description="PostGIS-backed telemetry coordinates, spatial viewport filtering, WebSocket updates, and historical playback."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              label={
                wsStatus === 'connected'
                  ? 'WebSocket Connected'
                  : wsStatus === 'reconnecting'
                    ? 'WebSocket Reconnecting'
                    : 'Polling / Disconnected'
              }
              tone={
                wsStatus === 'connected'
                  ? 'success'
                  : wsStatus === 'reconnecting'
                    ? 'warning'
                    : 'neutral'
              }
            />
            <Button
              variant={viewportMode ? 'primary' : 'secondary'}
              onClick={() => setViewportMode((v) => !v)}
            >
              {viewportMode ? 'Viewport Filter: ON' : 'Viewport Filter: OFF'}
            </Button>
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
        <div className="space-y-4 lg:col-span-2">
          <FleetMapPanel
            vehicles={filtered}
            geofences={geofences}
            selectedVehicleId={selectedId}
            onSelectVehicle={setSelectedId}
            routePoints={playback?.points ?? []}
            playbackPoint={activePlaybackPoint}
            onBoundsChange={setViewportBounds}
          />

          {selectedVehicle ? (
            <Panel
              title={`Historical Route Playback — ${selectedVehicle.registrationNumber}`}
              subtitle="Chronological persisted telemetry retrieved from PostgreSQL/PostGIS"
            >
              <div className="space-y-3 text-xs">
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
                    From (Local Time)
                    <input
                      type="datetime-local"
                      value={fromInput}
                      onChange={(e) => setFromInput(e.target.value)}
                      className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-[11px] font-medium text-slate-600">
                    To (Local Time)
                    <input
                      type="datetime-local"
                      value={toInput}
                      onChange={(e) => setToInput(e.target.value)}
                      className="rounded-md border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                    />
                  </label>
                  <Button
                    variant="secondary"
                    onClick={() => void loadPlayback(selectedVehicle.vehicleId)}
                    disabled={playbackLoading}
                  >
                    {playbackLoading ? 'Loading...' : 'Load Route'}
                  </Button>
                  {playback?.nextCursor ? (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        void loadPlayback(selectedVehicle.vehicleId, playback.nextCursor ?? undefined)
                      }
                      disabled={playbackLoading}
                    >
                      Load Next Page
                    </Button>
                  ) : null}
                </div>

                {playback && playback.summary.containsSimulated ? (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-amber-900">
                    <strong>Simulated Route Notice:</strong> This historical route includes simulator telemetry points and must not be treated as physical hardware tracking.
                  </div>
                ) : null}

                {playback && playback.points.length > 0 ? (
                  <div className="space-y-3 rounded-lg bg-slate-50 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-slate-700">
                      <span>
                        Points: <strong>{playback.summary.pointCount}</strong>
                      </span>
                      <span>
                        Distance (PostGIS):{' '}
                        <strong>{(playback.summary.distanceMeters / 1000).toFixed(2)} km</strong>
                      </span>
                      <span>
                        Max Speed: <strong>{playback.summary.maxSpeedKmh.toFixed(1)} km/h</strong>
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="primary"
                        onClick={() => {
                          if (playbackIndex >= playback.points.length - 1) setPlaybackIndex(0);
                          setIsPlaying((p) => !p);
                        }}
                      >
                        {isPlaying ? 'Pause' : 'Play'}
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setIsPlaying(false);
                          setPlaybackIndex(0);
                        }}
                      >
                        Reset
                      </Button>
                      <select
                        aria-label="Playback speed"
                        value={playbackSpeed}
                        onChange={(e) => setPlaybackSpeed(Number(e.target.value) as 1 | 2 | 4)}
                        className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      >
                        <option value={1}>1x</option>
                        <option value={2}>2x</option>
                        <option value={4}>4x</option>
                      </select>
                      <input
                        aria-label="Playback timeline slider"
                        type="range"
                        min={0}
                        max={Math.max(0, playback.points.length - 1)}
                        value={playbackIndex}
                        onChange={(e) => {
                          setIsPlaying(false);
                          setPlaybackIndex(Number(e.target.value));
                        }}
                        className="min-w-[160px] flex-1"
                      />
                    </div>

                    {activePlaybackPoint ? (
                      <div className="flex flex-wrap justify-between gap-2 border-t border-slate-200 pt-2 text-[11px] text-slate-700">
                        <span>
                          Frame {playbackIndex + 1}/{playback.points.length}:{' '}
                          <strong>
                            {activePlaybackPoint.latitude.toFixed(5)},{' '}
                            {activePlaybackPoint.longitude.toFixed(5)}
                          </strong>
                        </span>
                        <span>Speed: {activePlaybackPoint.speedKmh.toFixed(1)} km/h</span>
                        <span>
                          Time: {new Date(activePlaybackPoint.recordedAt).toLocaleString()}
                        </span>
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-slate-500">No persisted telemetry points in selected time range.</p>
                )}
              </div>
            </Panel>
          ) : null}
        </div>

        <Panel title="Vehicle Telemetry Panel" subtitle="Select a vehicle for metadata & recent points">
          {selectedVehicle ? (
            <div className="space-y-3 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <strong className="text-sm text-slate-900">
                    {selectedVehicle.registrationNumber}
                  </strong>
                  <p className="text-[11px] text-slate-500">
                    {selectedVehicle.vehicleName}
                    {selectedVehicle.vehicleType ? ` · ${selectedVehicle.vehicleType}` : ''}
                  </p>
                </div>
                <StatusBadge label={selectedVehicle.connectionStatus} />
              </div>

              {selectedVehicle.isSimulated ? (
                <StatusBadge label="SIMULATED GPS DATA" tone="warning" />
              ) : null}

              <div className="space-y-1 rounded-lg bg-slate-50 p-3 text-slate-700">
                {selectedVehicle.telemetry ? (
                  <>
                    <p>
                      Coords: {selectedVehicle.telemetry.latitude.toFixed(5)},{' '}
                      {selectedVehicle.telemetry.longitude.toFixed(5)}
                    </p>
                    <p>Speed: {selectedVehicle.telemetry.speedKmh} km/h</p>
                    <p>Source: {selectedVehicle.telemetry.dataSource}</p>
                    <p>
                      Updated: {new Date(selectedVehicle.telemetry.recordedAt).toLocaleString()}
                    </p>
                  </>
                ) : (
                  <p className="text-slate-500">No GPS fix received yet.</p>
                )}
                <p>
                  Driver:{' '}
                  <strong>{selectedVehicle.assignedDriverName ?? 'Unassigned'}</strong>
                </p>
                <p>
                  Trip:{' '}
                  <strong>
                    {selectedVehicle.activeTrip
                      ? `${selectedVehicle.activeTrip.origin} → ${selectedVehicle.activeTrip.destination} (${selectedVehicle.activeTrip.status})`
                      : 'None active'}
                  </strong>
                </p>
              </div>

              <div>
                <h3 className="font-semibold text-slate-800">
                  Recent Route Points ({playback?.points.length ?? 0})
                </h3>
                <ul className="mt-1.5 max-h-48 space-y-1 overflow-y-auto text-[11px] text-slate-600">
                  {(playback?.points ?? []).slice(-25).reverse().map((h) => (
                    <li
                      key={`${h.deviceId}-${h.recordedAt}`}
                      className="flex justify-between border-b border-slate-100 py-1"
                    >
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
              description="Adjust your search or viewport filter, or register vehicles first."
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
                    <p className="text-slate-500">
                      {v.vehicleName}
                      {v.assignedDriverName ? ` · ${v.assignedDriverName}` : ''}
                    </p>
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
