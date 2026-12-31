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
import {
  createTelemetryRetentionStore,
  isValidOrganizationId,
  isValidViewportBounds,
  VIEWPORT_REFRESH_DEBOUNCE_MS,
} from '@/lib/telemetry-state';

export default function LiveTrackingPage() {
  const { apiCall, refreshSession, session } = useAuth();
  const [vehicles, setVehicles] = useState<LiveVehicleTrackingView[]>([]);
  const [geofences, setGeofences] = useState<GeofenceView[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [wsStatus, setWsStatus] = useState<'connected' | 'reconnecting' | 'disconnected'>('disconnected');
  const [viewportMode, setViewportMode] = useState(false);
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

  // Authoritative latest refs keep React state updaters pure and decouple WebSocket lifecycle from viewport state
  const apiCallRef = useRef(apiCall);
  apiCallRef.current = apiCall;
  const refreshSessionRef = useRef(refreshSession);
  refreshSessionRef.current = refreshSession;
  const activeOrgIdRef = useRef<string | null>(session?.activeOrganization.id ?? null);
  activeOrgIdRef.current = session?.activeOrganization.id ?? null;

  const vehiclesRef = useRef<LiveVehicleTrackingView[]>(vehicles);
  const playbackRef = useRef<VehicleRoutePlaybackResponse | null>(playback);
  const playbackIndexRef = useRef<number>(playbackIndex);
  playbackIndexRef.current = playbackIndex;

  const viewportModeRef = useRef(viewportMode);
  viewportModeRef.current = viewportMode;
  const viewportBoundsRef = useRef<ViewportBounds | null>(null);

  const retentionStoreRef = useRef(createTelemetryRetentionStore());

  const requestEpochRef = useRef(0);
  const refreshInFlightRef = useRef(false);
  const queuedSilentRefreshRef = useRef(false);
  const debounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastOrgIdRef = useRef<string | null>(null);

  const commitVehicles = useCallback((next: LiveVehicleTrackingView[]) => {
    vehiclesRef.current = next;
    setVehicles(next);
  }, []);

  const commitPlayback = useCallback((next: VehicleRoutePlaybackResponse | null) => {
    playbackRef.current = next;
    setPlayback(next);
  }, []);

  const commitPlaybackIndex = useCallback((next: number) => {
    playbackIndexRef.current = next;
    setPlaybackIndex(next);
  }, []);

  const clearDebounceTimer = useCallback(() => {
    if (debounceTimerRef.current !== null) {
      clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
  }, []);

  const loadSnapshot = useCallback(
    async (options?: {
      silent?: boolean;
      viewportModeOverride?: boolean;
      boundsOverride?: ViewportBounds | null;
    }) => {
      const epoch = requestEpochRef.current;
      const snapshotToken = retentionStoreRef.current.beginSnapshotRequest();
      const effectiveViewportMode = options?.viewportModeOverride ?? viewportModeRef.current;
      const effectiveBounds =
        options?.boundsOverride !== undefined ? options.boundsOverride : viewportBoundsRef.current;
      const useViewport = effectiveViewportMode && isValidViewportBounds(effectiveBounds);

      if (options?.silent && refreshInFlightRef.current) {
        queuedSilentRefreshRef.current = true;
        return;
      }

      if (!options?.silent) setLoading(true);
      setError(null);
      refreshInFlightRef.current = true;

      try {
        const livePath = useViewport
          ? `/gps/spatial/viewport?west=${effectiveBounds.west}&south=${effectiveBounds.south}&east=${effectiveBounds.east}&north=${effectiveBounds.north}&limit=300`
          : '/gps/live';

        const [liveData, gfData] = await Promise.all([
          apiCallRef.current<LiveVehicleTrackingView[]>(livePath),
          apiCallRef.current<GeofenceView[]>('/geofences').catch(() => []),
        ]);

        // Ignore stale HTTP responses if tenant/organization switched or component unmounted while in-flight
        if (epoch !== requestEpochRef.current) return;

        const mergeOutcome = retentionStoreRef.current.mergeSnapshotWithMeta(liveData, {
          viewportMode: viewportModeRef.current,
          viewportBounds: viewportBoundsRef.current,
          currentVehicles: vehiclesRef.current,
          snapshotToken,
        });
        if (mergeOutcome.staleOrganizationEpoch) return;

        commitVehicles(mergeOutcome.vehicles);
        if (mergeOutcome.supersededByExit) {
          queuedSilentRefreshRef.current = true;
        }
        setGeofences(gfData);
      } catch (err) {
        if (epoch !== requestEpochRef.current) return;
        setError(err instanceof ApiClientError ? err.message : 'Unable to load live GPS tracking.');
      } finally {
        refreshInFlightRef.current = false;
        if (!options?.silent && epoch === requestEpochRef.current) {
          setLoading(false);
        }
        if (queuedSilentRefreshRef.current && epoch === requestEpochRef.current) {
          queuedSilentRefreshRef.current = false;
          void loadSnapshotRef.current({ silent: true });
        }
      }
    },
    [commitVehicles],
  );

  const loadSnapshotRef = useRef(loadSnapshot);
  loadSnapshotRef.current = loadSnapshot;

  const scheduleDebouncedRefresh = useCallback(
    (delayMs = VIEWPORT_REFRESH_DEBOUNCE_MS) => {
      clearDebounceTimer();
      debounceTimerRef.current = setTimeout(() => {
        debounceTimerRef.current = null;
        void loadSnapshotRef.current({ silent: true });
      }, delayMs);
    },
    [clearDebounceTimer],
  );

  const scheduleDebouncedRefreshRef = useRef(scheduleDebouncedRefresh);
  scheduleDebouncedRefreshRef.current = scheduleDebouncedRefresh;

  // Initial load and clean tenant-switch / session-expiry reset
  useEffect(() => {
    const activeOrgId = session?.activeOrganization.id ?? null;
    if (lastOrgIdRef.current !== activeOrgId) {
      requestEpochRef.current += 1;
      clearDebounceTimer();
      refreshInFlightRef.current = false;
      queuedSilentRefreshRef.current = false;
      retentionStoreRef.current.clear();
      viewportModeRef.current = false;
      viewportBoundsRef.current = null;
      setViewportMode(false);
      commitVehicles([]);
      setGeofences([]);
      setSelectedId(null);
      commitPlayback(null);
      commitPlaybackIndex(0);
      setIsPlaying(false);
      lastOrgIdRef.current = activeOrgId;
    }

    if (!session?.accessToken) {
      requestEpochRef.current += 1;
      clearDebounceTimer();
      retentionStoreRef.current.clear();
      commitVehicles([]);
      setGeofences([]);
      setLoading(false);
      return;
    }

    void loadSnapshotRef.current({ silent: vehiclesRef.current.length > 0 });

    return () => {
      requestEpochRef.current += 1;
      clearDebounceTimer();
    };
  }, [
    clearDebounceTimer,
    commitPlayback,
    commitPlaybackIndex,
    commitVehicles,
    session?.accessToken,
    session?.activeOrganization.id,
  ]);

  // Authenticated Socket.IO lifecycle: depends strictly on access token + active organization (NOT viewport state)
  useEffect(() => {
    const token = session?.accessToken;
    const orgId = session?.activeOrganization.id;
    if (!token || !orgId) {
      setWsStatus('disconnected');
      return;
    }

    let isInitialConnect = true;
    let disposed = false;
    let authRefreshTriggered = false;

    const socket = io(`${WS_BASE_URL}/telemetry`, {
      auth: { token },
      transports: ['websocket', 'polling'],
      reconnection: true,
    });

    const handleConnect = () => {
      if (disposed || activeOrgIdRef.current !== orgId) return;
      setWsStatus('connected');
      socket.emit('telemetry:subscribe', {
        organizationId: orgId,
      });
      if (!isInitialConnect) {
        void loadSnapshotRef.current({ silent: true });
      }
      isInitialConnect = false;
    };

    const handleDisconnect = () => {
      if (disposed) return;
      setWsStatus('disconnected');
    };

    const handleReconnectAttempt = () => {
      if (disposed) return;
      setWsStatus('reconnecting');
    };

    const handleConnectError = (err: unknown) => {
      if (disposed) return;
      setWsStatus('disconnected');
      const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
      if (/unauthoriz|forbidden|expired|jwt|token|401/i.test(message)) {
        socket.disconnect();
        setError('Live WebSocket authentication expired. Re-authenticating session...');
        if (!authRefreshTriggered) {
          authRefreshTriggered = true;
          void refreshSessionRef.current?.();
        }
      }
    };

    // Pure event-layer reconciliation (C-16, C-19, C-20): enforce strict org validation and bounded retention outside React setters
    const handleTelemetryUpdate = (update: NormalizedTelemetry) => {
      if (
        disposed ||
        !update ||
        typeof update !== 'object' ||
        activeOrgIdRef.current !== orgId ||
        !isValidOrganizationId(orgId)
      ) {
        return;
      }

      const result = retentionStoreRef.current.reconcile(vehiclesRef.current, update, {
        viewportMode: viewportModeRef.current,
        viewportBounds: viewportBoundsRef.current,
        expectedOrganizationId: orgId,
      });

      if (result.vehicles !== vehiclesRef.current) {
        commitVehicles(result.vehicles);
      }

      if (result.needsRefresh) {
        scheduleDebouncedRefreshRef.current(VIEWPORT_REFRESH_DEBOUNCE_MS);
      }
    };

    socket.on('connect', handleConnect);
    socket.on('disconnect', handleDisconnect);
    socket.on('connect_error', handleConnectError);
    socket.on('telemetry:update', handleTelemetryUpdate);
    socket.io.on('reconnect_attempt', handleReconnectAttempt);

    return () => {
      disposed = true;
      socket.off?.('connect', handleConnect);
      socket.off?.('disconnect', handleDisconnect);
      socket.off?.('connect_error', handleConnectError);
      socket.off?.('telemetry:update', handleTelemetryUpdate);
      socket.io.off?.('reconnect_attempt', handleReconnectAttempt);
      socket.disconnect();
    };
  }, [commitVehicles, session?.accessToken, session?.activeOrganization.id]);

  const handleBoundsChange = useCallback(
    (bounds: ViewportBounds) => {
      viewportBoundsRef.current = bounds;
      if (viewportModeRef.current) {
        scheduleDebouncedRefreshRef.current(VIEWPORT_REFRESH_DEBOUNCE_MS);
      }
    },
    [],
  );

  const handleToggleViewportMode = useCallback(() => {
    const next = !viewportModeRef.current;
    viewportModeRef.current = next;
    setViewportMode(next);
    clearDebounceTimer();
    void loadSnapshotRef.current({
      silent: true,
      viewportModeOverride: next,
      boundsOverride: viewportBoundsRef.current,
    });
  }, [clearDebounceTimer]);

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

        const epoch = requestEpochRef.current;
        const res = await apiCall<VehicleRoutePlaybackResponse>(
          `/gps/vehicles/${vehicleId}/playback?${params.toString()}`,
        );
        if (epoch !== requestEpochRef.current || !Array.isArray(res?.points)) return;

        const prev = playbackRef.current;
        if (cursorRecordedAt && prev && prev.vehicleId === vehicleId) {
          const merged = [...(prev.points ?? []), ...res.points];
          commitPlayback({
            vehicleId,
            points: merged,
            nextCursor: res.nextCursor,
            summary: {
              pointCount: merged.length,
              distanceMeters:
                Math.round(((prev.summary?.distanceMeters ?? 0) + (res.summary?.distanceMeters ?? 0)) * 100) / 100,
              startedAt: merged[0]?.recordedAt ?? null,
              endedAt: merged[merged.length - 1]?.recordedAt ?? null,
              maxSpeedKmh: Math.max(prev.summary?.maxSpeedKmh ?? 0, res.summary?.maxSpeedKmh ?? 0),
              containsSimulated: Boolean(prev.summary?.containsSimulated || res.summary?.containsSimulated),
            },
          });
        } else {
          commitPlayback(res);
          commitPlaybackIndex(0);
          setIsPlaying(false);
        }
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : 'Unable to load route playback.');
      } finally {
        setPlaybackLoading(false);
      }
    },
    [apiCall, commitPlayback, commitPlaybackIndex, fromInput, toInput],
  );

  useEffect(() => {
    if (!selectedId) {
      commitPlayback(null);
      setIsPlaying(false);
      commitPlaybackIndex(0);
      return;
    }
    void loadPlayback(selectedId);
  }, [commitPlayback, commitPlaybackIndex, loadPlayback, selectedId]);

  useEffect(() => {
    if (!isPlaying || !playback || playback.points.length <= 1) return;
    const intervalMs = Math.max(180, Math.round(900 / playbackSpeed));
    const timer = window.setInterval(() => {
      const lastIdx = playback.points.length - 1;
      const nextIdx = playbackIndexRef.current + 1;
      if (nextIdx >= lastIdx) {
        commitPlaybackIndex(lastIdx);
        setIsPlaying(false);
        return;
      }
      commitPlaybackIndex(nextIdx);
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [commitPlaybackIndex, isPlaying, playback, playbackSpeed]);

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
    playback && Array.isArray(playback.points) && playback.points.length > 0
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
              onClick={handleToggleViewportMode}
            >
              {viewportMode ? 'Viewport Filter: ON' : 'Viewport Filter: OFF'}
            </Button>
            <Button
              variant="secondary"
              onClick={() => void loadSnapshot({ silent: vehicles.length > 0 })}
            >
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
            onBoundsChange={handleBoundsChange}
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
                          if (playbackIndex >= playback.points.length - 1) commitPlaybackIndex(0);
                          setIsPlaying(!isPlaying);
                        }}
                      >
                        {isPlaying ? 'Pause' : 'Play'}
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setIsPlaying(false);
                          commitPlaybackIndex(0);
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
                          commitPlaybackIndex(Number(e.target.value));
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
                <div className="flex flex-wrap gap-1">
                  <StatusBadge
                    label={selectedVehicle.locationClassification ?? selectedVehicle.connectionStatus}
                    tone={
                      selectedVehicle.locationClassification === 'LIVE' ||
                      selectedVehicle.connectionStatus === 'ONLINE'
                        ? 'success'
                        : selectedVehicle.locationClassification === 'STALE' ||
                            selectedVehicle.locationClassification === 'LAST_KNOWN'
                          ? 'warning'
                          : 'neutral'
                    }
                  />
                </div>
              </div>

              {selectedVehicle.isSimulated ? (
                <StatusBadge label="SIMULATED GPS DATA" tone="warning" />
              ) : null}

              {(selectedVehicle.locationClassification === 'LAST_KNOWN' ||
                selectedVehicle.locationClassification === 'STALE' ||
                (selectedVehicle.telemetry && selectedVehicle.connectionStatus !== 'ONLINE')) ? (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                  <strong>Historical / Last-Known Position:</strong> Last telemetry is{' '}
                  {selectedVehicle.locationClassification ?? selectedVehicle.connectionStatus} and must not be interpreted as a real-time live coordinate.
                </div>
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
                ) : selectedVehicle.hasConfiguredGps ? (
                  <p className="text-amber-700">
                    GPS device paired — awaiting first coordinate transmission (UNAVAILABLE).
                  </p>
                ) : (
                  <p className="text-slate-500">
                    No GPS hardware configured for this vehicle yet (NOT_CONFIGURED).
                  </p>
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
