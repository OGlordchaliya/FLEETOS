import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DeviceConnectionStatus,
  TelemetryDataSource,
  type LiveVehicleTrackingView,
  type VehicleRoutePlaybackResponse,
} from '@fleetos/shared-types';

const wsMock = vi.hoisted(() => ({
  emit: vi.fn(),
  disconnect: vi.fn(),
  on: vi.fn(),
  ioOn: vi.fn(),
}));

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({
    on: wsMock.on,
    emit: wsMock.emit,
    disconnect: wsMock.disconnect,
    io: { on: wsMock.ioOn },
  })),
}));

vi.mock('@/components/map/FleetMapPanel', () => ({
  FleetMapPanel: ({
    routePoints = [],
    playbackPoint = null,
    onSelectVehicle,
  }: {
    routePoints?: unknown[];
    playbackPoint?: { recordedAt?: string } | null;
    onSelectVehicle?: (id: string) => void;
  }) => (
    <div data-testid="mock-map-panel">
      <span>routeCount:{routePoints.length}</span>
      <span>cursor:{playbackPoint?.recordedAt ?? 'none'}</span>
      <button type="button" onClick={() => onSelectVehicle?.('veh-1')}>
        Select Mock Vehicle
      </button>
    </div>
  ),
}));

const liveVehicles: LiveVehicleTrackingView[] = [
  {
    vehicleId: 'veh-1',
    registrationNumber: 'MH12-PLAY-1',
    vehicleName: 'Route Truck',
    vehicleType: 'TRUCK',
    assignedDriverName: 'Vikram Singh',
    activeTrip: null,
    lastUpdatedAt: '2026-12-07T10:15:00Z',
    connectionStatus: DeviceConnectionStatus.ONLINE,
    isSimulated: true,
    dataSource: TelemetryDataSource.SIMULATOR,
    telemetry: {
      vehicleId: 'veh-1',
      deviceId: 'dev-1',
      deviceIdentifier: 'SIM-1',
      latitude: 19.09,
      longitude: 72.89,
      speedKmh: 48,
      heading: 90,
      ignitionOn: true,
      odometerKm: 500,
      accuracyMeters: 5,
      recordedAt: '2026-12-07T10:15:00Z',
      dataSource: TelemetryDataSource.SIMULATOR,
      isSimulated: true,
      connectionStatus: DeviceConnectionStatus.ONLINE,
    },
  },
];

const playbackPayload: VehicleRoutePlaybackResponse = {
  vehicleId: 'veh-1',
  nextCursor: null,
  summary: {
    pointCount: 2,
    distanceMeters: 3420,
    startedAt: '2026-12-07T10:00:00Z',
    endedAt: '2026-12-07T10:15:00Z',
    maxSpeedKmh: 52,
    containsSimulated: true,
  },
  points: [
    {
      vehicleId: 'veh-1',
      deviceId: 'dev-1',
      deviceIdentifier: 'SIM-1',
      latitude: 19.076,
      longitude: 72.8777,
      speedKmh: 36,
      heading: 45,
      ignitionOn: true,
      odometerKm: 496.5,
      accuracyMeters: 5,
      recordedAt: '2026-12-07T10:00:00Z',
      dataSource: TelemetryDataSource.SIMULATOR,
      isSimulated: true,
      connectionStatus: DeviceConnectionStatus.ONLINE,
    },
    {
      vehicleId: 'veh-1',
      deviceId: 'dev-1',
      deviceIdentifier: 'SIM-1',
      latitude: 19.09,
      longitude: 72.89,
      speedKmh: 52,
      heading: 60,
      ignitionOn: true,
      odometerKm: 500,
      accuracyMeters: 5,
      recordedAt: '2026-12-07T10:15:00Z',
      dataSource: TelemetryDataSource.SIMULATOR,
      isSimulated: true,
      connectionStatus: DeviceConnectionStatus.ONLINE,
    },
  ],
};

const apiCallMock = vi.fn(async (path: string) => {
  if (path === '/gps/live') return liveVehicles;
  if (path === '/geofences') return [];
  if (path.startsWith('/gps/vehicles/veh-1/playback')) return playbackPayload;
  return [];
});

vi.mock('@/lib/auth-context', () => ({
  useAuth: () => ({
    session: {
      accessToken: 'jwt-token',
      activeOrganization: { id: 'org-1', name: 'Acme Fleet' },
    },
    apiCall: apiCallMock,
  }),
}));

import LiveTrackingPage from '../src/app/live-tracking/page';

describe('LiveTrackingPage — Historical Route Playback Controls & Simulation Notice', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('loads chronological route playback for selected vehicle, scrubs timeline frames, and flags simulated tracks', async () => {
    render(<LiveTrackingPage />);

    await waitFor(() => {
      expect(screen.getByText('MH12-PLAY-1')).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Select Mock Vehicle' }));

    await waitFor(() => {
      expect(screen.getByText(/3\.42 km/i)).toBeTruthy();
    });

    expect(screen.getByText(/Simulated Route Notice/i)).toBeTruthy();
    expect(screen.getByText('routeCount:2')).toBeTruthy();
    expect(screen.getByText('cursor:2026-12-07T10:00:00Z')).toBeTruthy();

    const slider = screen.getByLabelText('Playback timeline slider') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: '1' } });
    expect(screen.getByText('cursor:2026-12-07T10:15:00Z')).toBeTruthy();
    expect(screen.getByText(/Frame 2\/2:/i)).toBeTruthy();
  });
});
