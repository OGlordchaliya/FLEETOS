import { describe, expect, it } from 'vitest';
import {
  DeviceConnectionStatus,
  TelemetryDataSource,
  type LiveVehicleTrackingView,
  type NormalizedTelemetry,
} from '@fleetos/shared-types';
import type { ViewportBounds } from '@fleetos/map-core';
import {
  applyRealtimeTelemetryUpdate,
  isCoordinateWithinViewport,
  mergeSnapshotWithCachedRealtime,
  reconcileRealtimeTelemetryUpdate,
} from '../src/lib/telemetry-state';

describe('Real-Time WebSocket Client Telemetry State & Viewport Reconciliation (C-15)', () => {
  const bounds: ViewportBounds = {
    west: 72.8,
    south: 19.0,
    east: 72.95,
    north: 19.15,
  };

  const baseSnapshot: LiveVehicleTrackingView[] = [
    {
      vehicleId: 'veh-1',
      registrationNumber: 'MH12-0001',
      vehicleName: 'Prime Mover',
      vehicleType: 'TRUCK',
      assignedDriverName: 'Ravi Kumar',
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

  it('ignores out-of-order stale telemetry frames and applies newer updates cleanly in normal mode', () => {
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

  it('reconciles viewport boundaries: incremental update inside, remove on exit, fetch flag on unknown entry without fabrication, and stale suppression post-exit', () => {
    const latestTimestamps = new Map<string, number>();

    expect(isCoordinateWithinViewport(19.076, 72.8777, bounds)).toBe(true);
    expect(isCoordinateWithinViewport(18.5, 73.8, bounds)).toBe(false);

    // 1. Existing vehicle moves inside viewport -> incremental update, zero API refresh
    const insideMove = reconcileRealtimeTelemetryUpdate(
      baseSnapshot,
      {
        ...baseSnapshot[0]!.telemetry!,
        latitude: 19.08,
        longitude: 72.88,
        recordedAt: '2026-12-07T10:01:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, latestTimestamps },
    );
    expect(insideMove.action).toBe('updated_in_viewport');
    expect(insideMove.needsRefresh).toBe(false);
    expect(insideMove.vehicles).toHaveLength(1);
    expect(insideMove.vehicles[0]!.telemetry?.latitude).toBe(19.08);

    // 2. Existing vehicle crosses outside viewport -> immediately removed from list
    const leftViewport = reconcileRealtimeTelemetryUpdate(
      insideMove.vehicles,
      {
        ...baseSnapshot[0]!.telemetry!,
        latitude: 18.52,
        longitude: 73.85,
        recordedAt: '2026-12-07T10:03:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, latestTimestamps },
    );
    expect(leftViewport.action).toBe('removed_left_viewport');
    expect(leftViewport.needsRefresh).toBe(false);
    expect(leftViewport.vehicles).toHaveLength(0);

    // 3. Delayed out-of-order frame from 10:02 (inside bounds) after vehicle exited at 10:03 MUST be suppressed cleanly!
    const delayedReentry = reconcileRealtimeTelemetryUpdate(
      leftViewport.vehicles,
      {
        ...baseSnapshot[0]!.telemetry!,
        latitude: 19.076,
        longitude: 72.8777,
        recordedAt: '2026-12-07T10:02:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, latestTimestamps },
    );
    expect(delayedReentry.action).toBe('ignored_stale');
    expect(delayedReentry.needsRefresh).toBe(false);
    expect(delayedReentry.vehicles).toHaveLength(0);

    // 4. Unknown vehicle enters viewport -> does NOT fabricate dummy vehicle, signals metadata fetch needed
    const enteredViewport = reconcileRealtimeTelemetryUpdate(
      leftViewport.vehicles,
      {
        vehicleId: 'veh-2',
        deviceId: 'dev-2',
        deviceIdentifier: 'HW-2',
        latitude: 19.09,
        longitude: 72.89,
        speedKmh: 50,
        heading: 0,
        ignitionOn: true,
        odometerKm: null,
        accuracyMeters: null,
        recordedAt: '2026-12-07T10:04:00.000Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
        connectionStatus: DeviceConnectionStatus.ONLINE,
      },
      { viewportMode: true, viewportBounds: bounds, latestTimestamps },
    );
    expect(enteredViewport.action).toBe('entered_viewport_needs_fetch');
    expect(enteredViewport.needsRefresh).toBe(true);
    expect(enteredViewport.vehicles).toHaveLength(0);
  });

  it('merges backend HTTP snapshots with newer in-flight WebSocket coordinates without resurrecting exited vehicles', () => {
    const latestTimestamps = new Map<string, number>();
    const cachedWs = new Map<string, NormalizedTelemetry>([
      [
        'veh-1',
        {
          ...baseSnapshot[0]!.telemetry!,
          latitude: 18.52,
          longitude: 73.85,
          recordedAt: '2026-12-07T10:05:00.000Z', // Exited viewport while HTTP request was in-flight
        },
      ],
    ]);

    const merged = mergeSnapshotWithCachedRealtime(baseSnapshot, cachedWs, {
      viewportMode: true,
      viewportBounds: bounds,
      latestTimestamps,
    });
    expect(merged).toHaveLength(0);
  });

  it('rejects duplicate telemetry samples, rejects cross-tenant organizationId frames, and preserves simultaneous updates', () => {
    const latestTimestamps = new Map<string, number>();

    // Exact duplicate telemetry frame returns identical array reference with ignored_duplicate
    const dupResult = reconcileRealtimeTelemetryUpdate(
      baseSnapshot,
      { ...baseSnapshot[0]!.telemetry! },
      {
        viewportMode: true,
        viewportBounds: bounds,
        latestTimestamps,
        expectedOrganizationId: 'org-1',
      },
    );
    expect(dupResult.action).toBe('ignored_duplicate');
    expect(dupResult.needsRefresh).toBe(false);
    expect(dupResult.vehicles).toBe(baseSnapshot);

    // Cross-tenant frame (organizationId !== expectedOrganizationId) must be dropped cleanly
    const crossTenant = reconcileRealtimeTelemetryUpdate(
      baseSnapshot,
      {
        ...baseSnapshot[0]!.telemetry!,
        organizationId: 'org-attacker',
        latitude: 19.09,
        longitude: 72.89,
        recordedAt: '2026-12-07T10:15:00.000Z',
      },
      {
        viewportMode: true,
        viewportBounds: bounds,
        latestTimestamps,
        expectedOrganizationId: 'org-1',
      },
    );
    expect(crossTenant.action).toBe('ignored_cross_tenant');
    expect(crossTenant.needsRefresh).toBe(false);
    expect(crossTenant.vehicles).toBe(baseSnapshot);
    expect(latestTimestamps.has('veh-1')).toBe(false);

    // Two distinct vehicles seeded cleanly retain simultaneous updates without overwrites
    const twoVehicles: LiveVehicleTrackingView[] = [
      ...baseSnapshot,
      {
        ...baseSnapshot[0]!,
        vehicleId: 'veh-2',
        registrationNumber: 'MH12-0002',
        telemetry: {
          ...baseSnapshot[0]!.telemetry!,
          vehicleId: 'veh-2',
          deviceId: 'dev-2',
          deviceIdentifier: 'HW-2',
          latitude: 19.082,
          longitude: 72.882,
        },
      },
    ];

    const step1 = reconcileRealtimeTelemetryUpdate(
      twoVehicles,
      {
        ...twoVehicles[0]!.telemetry!,
        speedKmh: 61,
        recordedAt: '2026-12-07T10:05:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, latestTimestamps, expectedOrganizationId: 'org-1' },
    );
    const step2 = reconcileRealtimeTelemetryUpdate(
      step1.vehicles,
      {
        ...twoVehicles[1]!.telemetry!,
        speedKmh: 72,
        recordedAt: '2026-12-07T10:05:01.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, latestTimestamps, expectedOrganizationId: 'org-1' },
    );
    expect(step2.vehicles.find((v) => v.vehicleId === 'veh-1')?.telemetry?.speedKmh).toBe(61);
    expect(step2.vehicles.find((v) => v.vehicleId === 'veh-2')?.telemetry?.speedKmh).toBe(72);
  });
});
