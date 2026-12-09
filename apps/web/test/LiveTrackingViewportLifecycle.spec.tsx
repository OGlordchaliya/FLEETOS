import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DeviceConnectionStatus,
  TelemetryDataSource,
  type LiveVehicleTrackingView,
  type NormalizedTelemetry,
} from '@fleetos/shared-types';
import type { ViewportBounds } from '@fleetos/map-core';

const harness = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void;

  interface MockSocketRecord {
    token: string;
    orgIdHint?: string;
    handlers: Map<string, Listener[]>;
    ioHandlers: Map<string, Listener[]>;
    emit: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    ioOff: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    trigger: (event: string, ...args: unknown[]) => void;
    triggerIo: (event: string, ...args: unknown[]) => void;
  }

  const sockets: MockSocketRecord[] = [];
  let sessionState: {
    accessToken: string;
    activeOrganization: { id: string; name: string };
  } | null = {
    accessToken: 'jwt-org-1',
    activeOrganization: { id: 'org-1', name: 'Org One' },
  };
  let boundsCallback: ((b: ViewportBounds) => void) | null = null;
  let storeOptionsOverride: { maxCachedEntries?: number; maxTimestampEntries?: number } | undefined;
  let lastStoreInstance: unknown = null;
  const refreshSessionMock = vi.fn().mockResolvedValue(undefined);

  return {
    sockets,
    refreshSessionMock,
    getSession: () => sessionState,
    setSession: (next: typeof sessionState) => {
      sessionState = next;
    },
    setStoreOptionsOverride: (opts?: { maxCachedEntries?: number; maxTimestampEntries?: number }) => {
      storeOptionsOverride = opts;
    },
    getStoreOptionsOverride: () => storeOptionsOverride,
    setLastStore: (store: unknown) => {
      lastStoreInstance = store;
    },
    getLastStore: <T,>() => lastStoreInstance as T,
    setBoundsCallback: (cb: ((b: ViewportBounds) => void) | null) => {
      boundsCallback = cb;
    },
    emitBounds: (b: ViewportBounds) => {
      boundsCallback?.(b);
    },
    createSocket: (token: string) => {
      const handlers = new Map<string, Listener[]>();
      const ioHandlers = new Map<string, Listener[]>();
      const offFn = vi.fn((event: string, fn: Listener) => {
        handlers.set(
          event,
          (handlers.get(event) ?? []).filter((listener) => listener !== fn),
        );
      });
      const ioOffFn = vi.fn((event: string, fn: Listener) => {
        ioHandlers.set(
          event,
          (ioHandlers.get(event) ?? []).filter((listener) => listener !== fn),
        );
      });
      const rec: MockSocketRecord = {
        token,
        handlers,
        ioHandlers,
        emit: vi.fn(),
        off: offFn,
        ioOff: ioOffFn,
        disconnect: vi.fn(),
        trigger(event: string, ...args: unknown[]) {
          for (const fn of handlers.get(event) ?? []) fn(...args);
        },
        triggerIo(event: string, ...args: unknown[]) {
          for (const fn of ioHandlers.get(event) ?? []) fn(...args);
        },
      };
      sockets.push(rec);
      return {
        on(event: string, fn: Listener) {
          handlers.set(event, [...(handlers.get(event) ?? []), fn]);
        },
        off: offFn,
        emit: rec.emit,
        disconnect: rec.disconnect,
        io: {
          on(event: string, fn: Listener) {
            ioHandlers.set(event, [...(ioHandlers.get(event) ?? []), fn]);
          },
          off: ioOffFn,
        },
      };
    },
  };
});

vi.mock('socket.io-client', () => ({
  io: vi.fn((_url: string, opts: { auth?: { token?: string } }) =>
    harness.createSocket(opts?.auth?.token ?? ''),
  ),
}));

vi.mock('@/components/map/FleetMapPanel', () => ({
  FleetMapPanel: ({
    vehicles,
    routePoints = [],
    onSelectVehicle,
    onBoundsChange,
  }: {
    vehicles: LiveVehicleTrackingView[];
    routePoints?: unknown[];
    onSelectVehicle?: (vehicleId: string) => void;
    onBoundsChange?: (bounds: ViewportBounds) => void;
  }) => {
    harness.setBoundsCallback(onBoundsChange ?? null);
    return (
      <div data-testid="mock-map-panel">
        <span data-testid="map-vehicle-ids">
          {vehicles.map((v) => v.vehicleId).join(',')}
        </span>
        <span data-testid="map-route-count">{routePoints.length}</span>
        <div data-testid="mock-map-select-buttons">
          {vehicles.map((v) => (
            <button
              key={v.vehicleId}
              type="button"
              data-testid={`select-vehicle-${v.vehicleId}`}
              onClick={() => onSelectVehicle?.(v.vehicleId)}
            >
              {`Select ${v.vehicleId}`}
            </button>
          ))}
        </div>
      </div>
    );
  },
}));

const makeVehicle = (
  vehicleId: string,
  reg: string,
  lat: number,
  lng: number,
  recordedAt: string,
  driver = 'Anita Desai',
): LiveVehicleTrackingView => ({
  vehicleId,
  registrationNumber: reg,
  vehicleName: `Fleet ${reg}`,
  vehicleType: 'TRUCK',
  assignedDriverName: driver,
  activeTrip: { id: `trip-${vehicleId}`, status: 'IN_PROGRESS', origin: 'Mumbai', destination: 'Pune' },
  lastUpdatedAt: recordedAt,
  connectionStatus: DeviceConnectionStatus.ONLINE,
  isSimulated: false,
  dataSource: TelemetryDataSource.WEBHOOK,
  telemetry: {
    vehicleId,
    deviceId: `dev-${vehicleId}`,
    deviceIdentifier: `HW-${vehicleId}`,
    latitude: lat,
    longitude: lng,
    speedKmh: 50,
    heading: 90,
    ignitionOn: true,
    odometerKm: 1000,
    accuracyMeters: 5,
    recordedAt,
    dataSource: TelemetryDataSource.WEBHOOK,
    isSimulated: false,
    connectionStatus: DeviceConnectionStatus.ONLINE,
  },
});

const apiCallMock = vi.fn();

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    session: harness.getSession(),
    apiCall: apiCallMock,
    refreshSession: harness.refreshSessionMock,
  }),
}));

vi.mock('@/lib/telemetry-state', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/lib/telemetry-state')>();
  return {
    ...actual,
    createTelemetryRetentionStore: (opts?: { maxCachedEntries?: number; maxTimestampEntries?: number }) => {
      const store = actual.createTelemetryRetentionStore(harness.getStoreOptionsOverride() ?? opts);
      harness.setLastStore(store);
      return store;
    },
  };
});

import type { TelemetryRetentionStore } from '../src/lib/telemetry-state';
import LiveTrackingPage from '../src/app/live-tracking/page';

describe('LiveTrackingPage — C-14 WebSocket Stability, C-15 Viewport Reconciliation & C-16 Pure State Updaters', () => {
  beforeEach(() => {
    harness.sockets.length = 0;
    harness.refreshSessionMock.mockClear();
    harness.setStoreOptionsOverride(undefined);
    harness.setSession({
      accessToken: 'jwt-org-1',
      activeOrganization: { id: 'org-1', name: 'Org One' },
    });
    apiCallMock.mockReset();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('C-14: keeps WebSocket connected across viewport pans/toggles, hydrates reconnect using latest bounds, and isolates org switches cleanly', async () => {
    const initialVehicles = [
      makeVehicle('veh-1', 'MH12-0001', 19.076, 72.8777, '2026-12-07T10:00:00.000Z'),
    ];
    const viewportVehicles = [
      makeVehicle('veh-1', 'MH12-0001', 19.076, 72.8777, '2026-12-07T10:00:00.000Z'),
      makeVehicle('veh-2', 'MH14-NEW2', 19.09, 72.89, '2026-12-07T10:01:00.000Z', 'Suresh Naik'),
    ];

    apiCallMock.mockImplementation(async (path: string) => {
      if (path === '/gps/live') return initialVehicles;
      if (path.startsWith('/gps/spatial/viewport')) return viewportVehicles;
      if (path === '/geofences') return [];
      return [];
    });

    const { rerender, unmount } = render(<LiveTrackingPage />);

    await waitFor(() => {
      expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1');
    });

    expect(harness.sockets).toHaveLength(1);
    const sock = harness.sockets[0]!;

    // Simulate initial connect
    act(() => {
      sock.trigger('connect');
    });
    expect(sock.emit).toHaveBeenCalledWith('telemetry:subscribe', { organizationId: 'org-1' });
    expect(sock.disconnect).not.toHaveBeenCalled();

    // Pan/zoom map repeatedly BEFORE and AFTER enabling viewport mode -> socket MUST NOT recreate!
    act(() => {
      harness.emitBounds({ west: 72.7, south: 18.9, east: 73.1, north: 19.2 });
    });
    fireEvent.click(screen.getByRole('button', { name: /Viewport Filter: OFF/i }));
    await waitFor(() => {
      expect(apiCallMock).toHaveBeenCalledWith(expect.stringContaining('/gps/spatial/viewport?west=72.7'));
    });

    act(() => {
      harness.emitBounds({ west: 72.8, south: 19.0, east: 72.95, north: 19.15 });
      harness.emitBounds({ west: 72.81, south: 19.01, east: 72.94, north: 19.14 });
    });

    // Still the EXACT same single WebSocket connection (zero disconnects!)
    expect(harness.sockets).toHaveLength(1);
    expect(sock.disconnect).not.toHaveBeenCalled();

    // Simulate disconnect -> reconnect_attempt -> connect (reconnect hydration uses latest bounds 72.81!)
    apiCallMock.mockClear();
    act(() => {
      sock.trigger('disconnect');
      sock.triggerIo('reconnect_attempt');
    });
    expect(screen.getByText('WebSocket Reconnecting')).toBeTruthy();

    act(() => {
      sock.trigger('connect');
    });

    await waitFor(() => {
      expect(apiCallMock).toHaveBeenCalledWith(expect.stringContaining('west=72.81&south=19.01'));
    });
    expect(harness.sockets).toHaveLength(1);

    // Organization switch (tenant isolation) -> MUST disconnect Org 1 socket & connect Org 2
    apiCallMock.mockImplementation(async (path: string) => {
      if (path === '/gps/live') {
        return [makeVehicle('veh-org2', 'DL01-ORG2', 28.61, 77.2, '2026-12-07T10:05:00.000Z')];
      }
      return [];
    });
    harness.setSession({
      accessToken: 'jwt-org-2',
      activeOrganization: { id: 'org-2', name: 'Org Two' },
    });
    rerender(<LiveTrackingPage />);

    await waitFor(() => {
      expect(sock.disconnect).toHaveBeenCalledTimes(1);
      expect(harness.sockets).toHaveLength(2);
    });
    const sock2 = harness.sockets[1]!;
    act(() => {
      sock2.trigger('connect');
    });
    expect(sock2.emit).toHaveBeenCalledWith('telemetry:subscribe', { organizationId: 'org-2' });

    await waitFor(() => {
      expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-org2');
    });

    // Cross-tenant, missing, null, empty, and invalid-format telemetry events on org-2 socket MUST ALL be dropped cleanly
    for (const invalidOrg of ['org-1', undefined, null, '', '   ', '../org-2', 'bad org'] as const) {
      act(() => {
        sock2.trigger('telemetry:update', {
          vehicleId: 'veh-intruder',
          organizationId: invalidOrg,
          deviceId: 'dev-org1',
          deviceIdentifier: 'HW-ORG1',
          latitude: 28.62,
          longitude: 77.21,
          speedKmh: 99,
          heading: 90,
          ignitionOn: true,
          odometerKm: 500,
          accuracyMeters: 5,
          recordedAt: '2026-12-07T10:12:00.000Z',
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          connectionStatus: DeviceConnectionStatus.ONLINE,
        });
      });
    }
    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-org2');

    // Valid matching organizationId ('org-2') telemetry event IS accepted cleanly
    act(() => {
      sock2.trigger('telemetry:update', {
        vehicleId: 'veh-org2',
        organizationId: 'org-2',
        deviceId: 'dev-veh-org2',
        deviceIdentifier: 'HW-veh-org2',
        latitude: 28.63,
        longitude: 77.22,
        speedKmh: 84,
        heading: 90,
        ignitionOn: true,
        odometerKm: 1005,
        accuracyMeters: 5,
        recordedAt: '2026-12-07T10:13:00.000Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
        connectionStatus: DeviceConnectionStatus.ONLINE,
      });
    });
    fireEvent.click(screen.getByText('DL01-ORG2'));
    await waitFor(() => {
      expect(screen.getByText(/Speed:\s*84 km\/h/i)).toBeTruthy();
    });

    // Token rotation within same org reconnects socket without unmounting map canvas, and auth expiry disconnects cleanly
    harness.setSession({
      accessToken: 'jwt-org-2-rotated',
      activeOrganization: { id: 'org-2', name: 'Org Two' },
    });
    rerender(<LiveTrackingPage />);
    await waitFor(() => {
      expect(sock2.disconnect).toHaveBeenCalledTimes(1);
      expect(sock2.off).toHaveBeenCalledWith('telemetry:update', expect.any(Function));
      expect(harness.sockets).toHaveLength(3);
    });
    expect(screen.getByTestId('mock-map-panel')).toBeTruthy();

    const sock3 = harness.sockets[2]!;
    act(() => {
      sock3.trigger('connect_error', new Error('401 Unauthorized: jwt expired'));
    });
    expect(sock3.disconnect).toHaveBeenCalledTimes(1);
    expect(harness.refreshSessionMock).toHaveBeenCalledTimes(1);

    // Clearing expired session clears lingering tenant vehicles immediately
    harness.setSession(null);
    rerender(<LiveTrackingPage />);
    await waitFor(() => {
      expect(screen.queryByTestId('map-vehicle-ids')?.textContent ?? '').toBe('');
    });

    unmount();
    expect(sock3.off).toHaveBeenCalledWith('connect', expect.any(Function));
    expect(sock3.off).toHaveBeenCalledWith('disconnect', expect.any(Function));
    expect(sock3.off).toHaveBeenCalledWith('connect_error', expect.any(Function));
    expect(sock3.off).toHaveBeenCalledWith('telemetry:update', expect.any(Function));
    expect(sock3.ioOff).toHaveBeenCalledWith('reconnect_attempt', expect.any(Function));
    expect([...sock3.handlers.values()].every((arr) => arr.length === 0)).toBe(true);
    expect([...sock3.ioHandlers.values()].every((arr) => arr.length === 0)).toBe(true);
  });

  it('C-15: fetches complete metadata on viewport entry, removes vehicles on exit, rejects stale packets, and debounces rapid bursts', async () => {
    let viewportResponses: LiveVehicleTrackingView[] = [
      makeVehicle('veh-1', 'MH12-0001', 19.076, 72.8777, '2026-12-07T10:00:00.000Z'),
    ];

    apiCallMock.mockImplementation(async (path: string) => {
      if (path === '/gps/live') return viewportResponses;
      if (path.startsWith('/gps/spatial/viewport')) return viewportResponses;
      return [];
    });

    render(<LiveTrackingPage />);

    await waitFor(() => {
      expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1');
    });

    const sock = harness.sockets[0]!;
    act(() => {
      sock.trigger('connect');
      harness.emitBounds({ west: 72.8, south: 19.0, east: 72.95, north: 19.15 });
    });

    fireEvent.click(screen.getByRole('button', { name: /Viewport Filter: OFF/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Viewport Filter: ON/i })).toBeTruthy();
    });

    apiCallMock.mockClear();

    // 1. Out-of-order stale frame MUST be ignored without updating or fetching
    const staleFrame: NormalizedTelemetry = {
      vehicleId: 'veh-1',
      organizationId: 'org-1',
      deviceId: 'dev-veh-1',
      deviceIdentifier: 'HW-veh-1',
      latitude: 18.0,
      longitude: 73.9,
      speedKmh: 10,
      heading: 0,
      ignitionOn: false,
      odometerKm: 900,
      accuracyMeters: 5,
      recordedAt: '2026-12-07T09:50:00.000Z',
      dataSource: TelemetryDataSource.WEBHOOK,
      isSimulated: false,
      connectionStatus: DeviceConnectionStatus.ONLINE,
    };
    act(() => {
      sock.trigger('telemetry:update', staleFrame);
    });
    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1');

    // 2. Rapid burst of unknown vehicles entering viewport -> debounced into 1 viewport fetch returning complete metadata
    vi.useFakeTimers();
    viewportResponses = [
      makeVehicle('veh-1', 'MH12-0001', 19.076, 72.8777, '2026-12-07T10:00:00.000Z'),
      makeVehicle('veh-2', 'MH14-NEW2', 19.088, 72.885, '2026-12-07T10:02:00.000Z', 'Karan Johar'),
      makeVehicle('veh-3', 'MH14-NEW3', 19.092, 72.891, '2026-12-07T10:02:05.000Z', 'Rhea Sen'),
    ];

    for (const [id, lat, lng, ts] of [
      ['veh-2', 19.088, 72.885, '2026-12-07T10:02:00.000Z'],
      ['veh-3', 19.092, 72.891, '2026-12-07T10:02:05.000Z'],
      ['veh-4', 19.095, 72.895, '2026-12-07T10:02:08.000Z'],
    ] as const) {
      act(() => {
        sock.trigger('telemetry:update', {
          vehicleId: id,
          organizationId: 'org-1',
          deviceId: `dev-${id}`,
          deviceIdentifier: `HW-${id}`,
          latitude: lat,
          longitude: lng,
          speedKmh: 55,
          heading: 90,
          ignitionOn: true,
          odometerKm: 200,
          accuracyMeters: 4,
          recordedAt: ts,
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          connectionStatus: DeviceConnectionStatus.ONLINE,
        });
      });
    }

    // Immediately zero uncontrolled fetches occurred before debounce window expires
    expect(apiCallMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    const viewportCalls = apiCallMock.mock.calls.filter(([p]) =>
      String(p).startsWith('/gps/spatial/viewport'),
    );
    expect(viewportCalls).toHaveLength(1);
    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1,veh-2,veh-3');
    expect(screen.getByText('MH14-NEW2')).toBeTruthy();
    expect(screen.getByText(/Karan Johar/i)).toBeTruthy();

    // 3. Vehicle veh-1 moves OUTSIDE viewport -> immediately removed cleanly
    act(() => {
      sock.trigger('telemetry:update', {
        vehicleId: 'veh-1',
        organizationId: 'org-1',
        deviceId: 'dev-veh-1',
        deviceIdentifier: 'HW-veh-1',
        latitude: 18.5,
        longitude: 73.85,
        speedKmh: 70,
        heading: 180,
        ignitionOn: true,
        odometerKm: 1020,
        accuracyMeters: 5,
        recordedAt: '2026-12-07T10:06:00.000Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
        connectionStatus: DeviceConnectionStatus.ONLINE,
      });
    });

    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-2,veh-3');
  });

  it('C-15 & C-16: runs cleanly under React.StrictMode with simultaneous telemetry updates, API failure preservation, and retry recovery', async () => {
    const v1 = makeVehicle('veh-1', 'MH12-0001', 19.076, 72.8777, '2026-12-07T10:00:00.000Z');
    const v2 = makeVehicle('veh-2', 'MH12-0002', 19.08, 72.88, '2026-12-07T10:00:00.000Z', 'Meera Rao');
    const v3 = makeVehicle('veh-3', 'MH14-ENT3', 19.09, 72.89, '2026-12-07T10:03:00.000Z', 'Kabir Das');

    let failNextViewportFetch = true;
    apiCallMock.mockImplementation(async (path: string) => {
      if (path === '/gps/live') return [v1, v2];
      if (path.startsWith('/gps/spatial/viewport')) {
        if (failNextViewportFetch) {
          throw new Error('Temporary PostGIS viewport timeout');
        }
        return [v1, v2, v3];
      }
      if (path.includes('/playback')) {
        return {
          vehicleId: 'veh-1',
          points: [],
          nextCursor: null,
          summary: {
            pointCount: 0,
            distanceMeters: 0,
            startedAt: null,
            endedAt: null,
            maxSpeedKmh: 0,
            containsSimulated: false,
          },
        };
      }
      return [];
    });

    render(
      <React.StrictMode>
        <LiveTrackingPage />
      </React.StrictMode>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1,veh-2');
    });

    const activeSock = harness.sockets[harness.sockets.length - 1]!;
    act(() => {
      activeSock.trigger('connect');
      harness.emitBounds({ west: 72.8, south: 19.0, east: 72.95, north: 19.15 });
    });

    // Enable viewport filter; first fetch fails -> must preserve existing vehicles rather than wiping state!
    fireEvent.click(screen.getByRole('button', { name: /Viewport Filter: OFF/i }));
    await waitFor(() => {
      expect(screen.getByText(/Unable to load live GPS tracking|Temporary PostGIS viewport timeout/i)).toBeTruthy();
    });
    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1,veh-2');

    // Simultaneous telemetry updates for veh-1 and veh-2 in one synchronous batch must preserve BOTH updates
    act(() => {
      activeSock.trigger('telemetry:update', {
        ...v1.telemetry!,
        organizationId: 'org-1',
        latitude: 19.077,
        longitude: 72.878,
        speedKmh: 66,
        recordedAt: '2026-12-07T10:02:00.000Z',
      });
      activeSock.trigger('telemetry:update', {
        ...v2.telemetry!,
        organizationId: 'org-1',
        latitude: 19.081,
        longitude: 72.881,
        speedKmh: 77,
        recordedAt: '2026-12-07T10:02:01.000Z',
      });
    });

    // Unknown vehicle veh-3 enters while strict mode + debouncer run -> triggers 1 retry fetch which now succeeds
    failNextViewportFetch = false;
    vi.useFakeTimers();
    act(() => {
      activeSock.trigger('telemetry:update', {
        ...v3.telemetry!,
        organizationId: 'org-1',
        recordedAt: '2026-12-07T10:03:00.000Z',
      });
    });
    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1,veh-2');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1,veh-2,veh-3');
    expect(screen.getByText('MH14-ENT3')).toBeTruthy();
    expect(screen.getByText(/Kabir Das/i)).toBeTruthy();

    // Verify simultaneous updates from before retry were preserved by mergeSnapshotWithCachedRealtime
    vi.useRealTimers();
    fireEvent.click(screen.getByText('MH12-0001'));
    await waitFor(() => {
      expect(screen.getByText(/Speed: 66 km\/h/i)).toBeTruthy();
    });
  });

  it('C-19: handles 1,000 outside-viewport telemetry events without extra fetches, retains known exit ordering, and preserves active vehicles', async () => {
    const v1 = makeVehicle('veh-1', 'MH12-0001', 19.076, 72.8777, '2026-12-07T10:00:00.000Z');
    apiCallMock.mockImplementation(async (path: string) => {
      if (path === '/gps/live' || path.startsWith('/gps/spatial/viewport')) return [v1];
      return [];
    });

    render(<LiveTrackingPage />);
    await waitFor(() => {
      expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1');
    });

    const sock = harness.sockets[0]!;
    act(() => {
      sock.trigger('connect');
      harness.emitBounds({ west: 72.8, south: 19.0, east: 72.95, north: 19.15 });
    });

    fireEvent.click(screen.getByRole('button', { name: /Viewport Filter: OFF/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Viewport Filter: ON/i })).toBeTruthy();
    });

    apiCallMock.mockClear();

    // Flood 1,000 unknown outside-viewport packets -> zero refreshes, veh-1 intact
    act(() => {
      for (let i = 0; i < 1000; i += 1) {
        sock.trigger('telemetry:update', {
          vehicleId: `outside-flood-${i}`,
          organizationId: 'org-1',
          deviceId: `dev-out-${i}`,
          deviceIdentifier: `HW-OUT-${i}`,
          latitude: 28.6,
          longitude: 77.2,
          speedKmh: 50,
          heading: 0,
          ignitionOn: true,
          odometerKm: 100,
          accuracyMeters: 5,
          recordedAt: '2026-12-07T10:05:00.000Z',
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          connectionStatus: DeviceConnectionStatus.ONLINE,
        });
      }
    });

    expect(apiCallMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1');

    // veh-1 exits at 10:06, delayed frame at 10:04 must NOT resurrect or fetch
    act(() => {
      sock.trigger('telemetry:update', {
        ...v1.telemetry!,
        organizationId: 'org-1',
        latitude: 18.3,
        longitude: 73.9,
        recordedAt: '2026-12-07T10:06:00.000Z',
      });
      sock.trigger('telemetry:update', {
        ...v1.telemetry!,
        organizationId: 'org-1',
        latitude: 19.076,
        longitude: 72.8777,
        recordedAt: '2026-12-07T10:04:00.000Z',
      });
    });

    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('');
    expect(apiCallMock).not.toHaveBeenCalled();
  });

  it('C-20: preserves playback, vehicle list, and viewport idle state against invalid/missing/cross-org WS events and across org switches', async () => {
    const v1 = makeVehicle('veh-1', 'MH12-0001', 19.076, 72.8777, '2026-12-08T10:00:00.000Z');
    apiCallMock.mockImplementation(async (path: string) => {
      if (path === '/gps/live' || path.startsWith('/gps/spatial/viewport')) return [v1];
      if (path.includes('/playback')) {
        return {
          vehicleId: 'veh-1',
          nextCursor: null,
          summary: {
            pointCount: 2,
            distanceMeters: 2100,
            startedAt: '2026-12-08T09:50:00.000Z',
            endedAt: '2026-12-08T10:00:00.000Z',
            maxSpeedKmh: 55,
            containsSimulated: false,
          },
          points: [
            { ...v1.telemetry!, organizationId: 'org-1', recordedAt: '2026-12-08T09:50:00.000Z' },
            { ...v1.telemetry!, organizationId: 'org-1', latitude: 19.08, longitude: 72.88, recordedAt: '2026-12-08T10:00:00.000Z' },
          ],
        };
      }
      return [];
    });

    const { rerender } = render(<LiveTrackingPage />);
    await waitFor(() => {
      expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1');
    });

    // Select vehicle & confirm route playback loads cleanly
    fireEvent.click(screen.getByText('MH12-0001'));
    await waitFor(() => {
      expect(screen.getByTestId('map-route-count').textContent).toBe('2');
    });

    const sock1 = harness.sockets[0]!;
    act(() => {
      sock1.trigger('connect');
      harness.emitBounds({ west: 72.8, south: 19.0, east: 72.95, north: 19.15 });
    });

    fireEvent.click(screen.getByRole('button', { name: /Viewport Filter: OFF/i }));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: /Viewport Filter: ON/i })).toBeTruthy();
    });

    apiCallMock.mockClear();

    // Inject missing, null, empty, whitespace, invalid-format, and cross-org telemetry events
    for (const badOrg of [undefined, null, '', '   ', '../org-1', 'bad org', 'org-2'] as const) {
      act(() => {
        sock1.trigger('telemetry:update', {
          vehicleId: 'veh-intruder',
          organizationId: badOrg,
          deviceId: 'dev-bad',
          deviceIdentifier: 'HW-BAD',
          latitude: 19.09,
          longitude: 72.89,
          speedKmh: 110,
          heading: 90,
          ignitionOn: true,
          odometerKm: 500,
          accuracyMeters: 5,
          recordedAt: '2026-12-08T10:30:00.000Z',
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          connectionStatus: DeviceConnectionStatus.ONLINE,
        });
      });
    }

    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-1');
    expect(screen.getByTestId('map-route-count').textContent).toBe('2');
    expect(apiCallMock).not.toHaveBeenCalled();

    // Organization switch invalidates org-1 state/playback and rejects delayed org-1 events on both old & new sockets
    apiCallMock.mockImplementation(async (path: string) => {
      if (path === '/gps/live') {
        return [makeVehicle('veh-org2', 'DL01-ORG2', 28.61, 77.2, '2026-12-08T10:35:00.000Z')];
      }
      return [];
    });
    harness.setSession({
      accessToken: 'jwt-org-2',
      activeOrganization: { id: 'org-2', name: 'Org Two' },
    });
    rerender(<LiveTrackingPage />);

    await waitFor(() => {
      expect(harness.sockets).toHaveLength(2);
      expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-org2');
    });
    expect(screen.getByTestId('map-route-count').textContent).toBe('0');

    const sock2 = harness.sockets[1]!;
    apiCallMock.mockClear();

    // Delayed org-1 event via old sock1 AND spoofed org-1 event via sock2 MUST both be ignored
    act(() => {
      sock1.trigger('telemetry:update', {
        ...v1.telemetry!,
        organizationId: 'org-1',
        recordedAt: '2026-12-08T10:40:00.000Z',
      });
      sock2.trigger('telemetry:update', {
        ...v1.telemetry!,
        organizationId: 'org-1',
        recordedAt: '2026-12-08T10:41:00.000Z',
      });
    });

    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-org2');
    expect(screen.getByTestId('map-route-count').textContent).toBe('0');
    expect(apiCallMock).not.toHaveBeenCalled();
  });

  it('C-19 real UI state transitions: exited vehicle evicted from both caches never resurrects from stale HTTP snapshot, unrelated earlier vehicle accepted, delayed exit handled, and limits enforced', async () => {
    harness.setStoreOptionsOverride({ maxCachedEntries: 2, maxTimestampEntries: 3 });

    const vehA = makeVehicle('veh-A', 'MH12-A', 19.076, 72.8777, '2026-12-08T10:00:00.000Z', 'Driver A');
    const vehP1 = makeVehicle('veh-P1', 'MH12-P1', 19.08, 72.88, '2026-12-08T10:00:00.000Z', 'Driver P1');
    const vehP2 = makeVehicle('veh-P2', 'MH12-P2', 19.081, 72.881, '2026-12-08T10:00:00.000Z', 'Driver P2');
    const vehP3 = makeVehicle('veh-P3', 'MH12-P3', 19.082, 72.882, '2026-12-08T10:00:00.000Z', 'Driver P3');
    const vehP4 = makeVehicle('veh-P4', 'MH12-P4', 19.083, 72.883, '2026-12-08T10:00:00.000Z', 'Driver P4');
    const vehB = makeVehicle('veh-B', 'MH12-B', 19.088, 72.888, '2026-12-08T11:00:00.000Z', 'Driver B');

    let resolveInFlightViewport!: (data: LiveVehicleTrackingView[]) => void;
    let viewportFetchCount = 0;

    apiCallMock.mockImplementation((path: string) => {
      if (path === '/gps/live') {
        return Promise.resolve([vehA, vehP1, vehP2, vehP3, vehP4]);
      }
      if (path.startsWith('/gps/spatial/viewport')) {
        viewportFetchCount += 1;
        if (viewportFetchCount === 1) {
          // Hold request #1 in flight while WS exits + cache eviction occur
          return new Promise<LiveVehicleTrackingView[]>((resolve) => {
            resolveInFlightViewport = resolve;
          });
        }
        // Request #2 (triggered automatically after superseded exit) returns post-exit server truth
        return Promise.resolve([vehP1, vehP2, vehP3, vehP4, vehB]);
      }
      return Promise.resolve([]);
    });

    render(<LiveTrackingPage />);
    await waitFor(() => {
      expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-A,veh-P1,veh-P2,veh-P3,veh-P4');
    });

    const store = harness.getLastStore<TelemetryRetentionStore>();
    expect(store.getLimits()).toEqual({ maxCachedEntries: 2, maxTimestampEntries: 3 });
    expect(store.getStats().timestampCount).toBeLessThanOrEqual(3);

    const sock = harness.sockets[0]!;
    act(() => {
      sock.trigger('connect');
      harness.emitBounds({ west: 72.8, south: 19.0, east: 72.95, north: 19.15 });
    });

    // Enable viewport mode -> starts HTTP request #1 (holds in flight with exitRevision=0)
    fireEvent.click(screen.getByRole('button', { name: /Viewport Filter: OFF/i }));
    await waitFor(() => {
      expect(viewportFetchCount).toBe(1);
    });

    // 1. Vehicle A exits viewport via WS (at 12:00:00)
    act(() => {
      sock.trigger('telemetry:update', {
        ...vehA.telemetry!,
        organizationId: 'org-1',
        latitude: 18.4,
        longitude: 73.9,
        recordedAt: '2026-12-08T12:00:00.000Z',
      });
    });
    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-P1,veh-P2,veh-P3,veh-P4');

    // 2. Simultaneous updates across P1..P4 evict veh-A from BOTH cachedRealtime (cap 2) and latestTimestamps (cap 3)
    act(() => {
      for (const peer of [vehP1, vehP2, vehP3, vehP4]) {
        sock.trigger('telemetry:update', {
          ...peer.telemetry!,
          organizationId: 'org-1',
          speedKmh: 72,
          recordedAt: '2026-12-08T12:05:00.000Z',
        });
      }
    });

    expect(store.hasCachedVehicle('veh-A')).toBe(false);
    expect(store.hasTimestampFor('veh-A')).toBe(false);
    expect(store.getStats().cachedCount).toBeLessThanOrEqual(2);
    expect(store.getStats().timestampCount).toBeLessThanOrEqual(3);

    // 3. Stale in-flight HTTP request #1 resolves containing veh-A -> MUST NOT resurrect veh-A in React DOM!
    //    AND auto-queued request #2 runs immediately to converge on post-exit server snapshot!
    await act(async () => {
      resolveInFlightViewport([vehA, vehP1, vehP2, vehP3, vehP4]);
    });

    await waitFor(() => {
      expect(viewportFetchCount).toBe(2);
      expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-P1,veh-P2,veh-P3,veh-P4,veh-B');
    });
    expect(screen.queryByText('MH12-A')).toBeNull();
    // P1..P4 must retain their fresher 12:05 / 72 km/h WS telemetry rather than regressing to 10:00 snapshot
    fireEvent.click(screen.getByTestId('select-vehicle-veh-P1'));
    await waitFor(() => {
      expect(screen.getByText(/Speed:\s*72 km\/h/i)).toBeTruthy();
    });

    // 4. Unrelated Vehicle B update with EARLIER timestamp (11:30:00 < veh-A's 12:00:00 & P1..P4's 12:05:00!) MUST succeed cleanly!
    act(() => {
      sock.trigger('telemetry:update', {
        ...vehB.telemetry!,
        organizationId: 'org-1',
        speedKmh: 91,
        recordedAt: '2026-12-08T11:30:00.000Z',
      });
    });
    fireEvent.click(screen.getByTestId('select-vehicle-veh-B'));
    await waitFor(() => {
      expect(screen.getByText('MH12-B')).toBeTruthy();
      expect(screen.getByText(/Speed:\s*91 km\/h/i)).toBeTruthy();
    });

    // 5. Delayed out-of-order outside-viewport frame for veh-P2 (12:04:00 < 12:05:00) MUST NOT remove veh-P2;
    //    only a newer outside-viewport frame (12:10:00) removes veh-P2 cleanly.
    act(() => {
      sock.trigger('telemetry:update', {
        ...vehP2.telemetry!,
        organizationId: 'org-1',
        latitude: 18.2,
        longitude: 73.9,
        recordedAt: '2026-12-08T12:04:00.000Z',
      });
    });
    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-P1,veh-P2,veh-P3,veh-P4,veh-B');

    act(() => {
      sock.trigger('telemetry:update', {
        ...vehP2.telemetry!,
        organizationId: 'org-1',
        latitude: 18.2,
        longitude: 73.9,
        recordedAt: '2026-12-08T12:10:00.000Z',
      });
    });
    expect(screen.getByTestId('map-vehicle-ids').textContent).toBe('veh-P1,veh-P3,veh-P4,veh-B');
    expect(store.getStats().cachedCount).toBeLessThanOrEqual(2);
    expect(store.getStats().timestampCount).toBeLessThanOrEqual(3);
  });
});
