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
    disconnect: ReturnType<typeof vi.fn>;
    trigger: (event: string, ...args: unknown[]) => void;
    triggerIo: (event: string, ...args: unknown[]) => void;
  }

  const sockets: MockSocketRecord[] = [];
  let sessionState = {
    accessToken: 'jwt-org-1',
    activeOrganization: { id: 'org-1', name: 'Org One' },
  };
  let boundsCallback: ((b: ViewportBounds) => void) | null = null;

  return {
    sockets,
    getSession: () => sessionState,
    setSession: (next: typeof sessionState) => {
      sessionState = next;
    },
    setBoundsCallback: (cb: ((b: ViewportBounds) => void) | null) => {
      boundsCallback = cb;
    },
    emitBounds: (b: ViewportBounds) => {
      boundsCallback?.(b);
    },
    createSocket: (token: string) => {
      const handlers = new Map<string, Listener[]>();
      const ioHandlers = new Map<string, Listener[]>();
      const rec: MockSocketRecord = {
        token,
        handlers,
        ioHandlers,
        emit: vi.fn(),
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
        emit: rec.emit,
        disconnect: rec.disconnect,
        io: {
          on(event: string, fn: Listener) {
            ioHandlers.set(event, [...(ioHandlers.get(event) ?? []), fn]);
          },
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
    onBoundsChange,
  }: {
    vehicles: LiveVehicleTrackingView[];
    onBoundsChange?: (bounds: ViewportBounds) => void;
  }) => {
    harness.setBoundsCallback(onBoundsChange ?? null);
    return (
      <div data-testid="mock-map-panel">
        <span data-testid="map-vehicle-ids">
          {vehicles.map((v) => v.vehicleId).join(',')}
        </span>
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
  }),
}));

import LiveTrackingPage from '../src/app/live-tracking/page';

describe('LiveTrackingPage — C-14 WebSocket Lifecycle Stability & C-15 Viewport Membership Sync', () => {
  beforeEach(() => {
    harness.sockets.length = 0;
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

    unmount();
    expect(sock2.disconnect).toHaveBeenCalledTimes(1);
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
});
