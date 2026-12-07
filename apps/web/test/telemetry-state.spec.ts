import { describe, expect, it } from 'vitest';
import {
  DeviceConnectionStatus,
  TelemetryDataSource,
  type LiveVehicleTrackingView,
  type NormalizedTelemetry,
} from '@fleetos/shared-types';
import { applyRealtimeTelemetryUpdate } from '../src/lib/telemetry-state';

describe('Real-Time WebSocket Client Telemetry State Sync', () => {
  const baseSnapshot: LiveVehicleTrackingView[] = [
    {
      vehicleId: 'veh-1',
      registrationNumber: 'MH12-0001',
      vehicleName: 'Prime Mover',
      vehicleType: 'TRUCK',
      assignedDriverName: null,
      activeTrip: null,
      lastUpdatedAt: '2026-12-07T10:00:00.000Z',
      connectionStatus: DeviceConnectionStatus.ONLINE,
      isSimulated: false,
      dataSource: TelemetryDataSource.WEBHOOK,
      telemetry: {
        vehicleId: 'veh-1',
        deviceId: 'dev-1',
        deviceIdentifier: 'HW-1',
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 45,
        heading: 90,
        ignitionOn: true,
        odometerKm: 1200,
        accuracyMeters: 5,
        recordedAt: '2026-12-07T10:00:00.000Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
        connectionStatus: DeviceConnectionStatus.ONLINE,
      },
    },
  ];

  it('ignores out-of-order stale telemetry frames and applies newer updates cleanly', () => {
    const staleUpdate: NormalizedTelemetry = {
      ...baseSnapshot[0]!.telemetry!,
      latitude: 18.5,
      longitude: 73.5,
      speedKmh: 10,
      recordedAt: '2026-12-07T09:55:00.000Z',
    };

    const afterStale = applyRealtimeTelemetryUpdate(baseSnapshot, staleUpdate);
    expect(afterStale[0]!.telemetry?.latitude).toBe(19.076);
    expect(afterStale[0]!.telemetry?.recordedAt).toBe('2026-12-07T10:00:00.000Z');

    const newerUpdate: NormalizedTelemetry = {
      ...baseSnapshot[0]!.telemetry!,
      latitude: 19.12,
      longitude: 72.91,
      speedKmh: 62,
      recordedAt: '2026-12-07T10:02:00.000Z',
    };

    const afterNewer = applyRealtimeTelemetryUpdate(afterStale, newerUpdate);
    expect(afterNewer[0]!.telemetry?.latitude).toBe(19.12);
    expect(afterNewer[0]!.telemetry?.speedKmh).toBe(62);
    expect(afterNewer[0]!.lastUpdatedAt).toBe('2026-12-07T10:02:00.000Z');
  });
});
