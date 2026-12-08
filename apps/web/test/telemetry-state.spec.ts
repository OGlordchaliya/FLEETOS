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
  createTelemetryRetentionStore,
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

  it('C-19: drops unknown outside-viewport packets without memory growth, preserves exit ordering across bounded LRU eviction, and clears on tenant switch', () => {
    const store = createTelemetryRetentionStore({
      maxCachedEntries: 15,
      maxTimestampEntries: 25,
    });

    // 1. Seed 1 active visible vehicle inside viewport via snapshot merge
    let current = store.mergeSnapshot(baseSnapshot, {
      viewportMode: true,
      viewportBounds: bounds,
    });
    expect(store.getStats().activeCount).toBe(1);
    expect(store.getStats().timestampCount).toBe(1);

    // 2. Simulate 2,500 outside-viewport telemetry events from unknown vehicles -> ZERO retention growth!
    for (let i = 0; i < 2500; i += 1) {
      const res = store.reconcile(
        current,
        {
          vehicleId: `unknown-out-${i}`,
          deviceId: `dev-out-${i}`,
          deviceIdentifier: `HW-OUT-${i}`,
          latitude: 28.61,
          longitude: 77.2,
          speedKmh: 40,
          heading: 0,
          ignitionOn: true,
          odometerKm: 100,
          accuracyMeters: 5,
          recordedAt: new Date(Date.parse('2026-12-07T10:01:00.000Z') + i * 1000).toISOString(),
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
          connectionStatus: DeviceConnectionStatus.ONLINE,
        },
        { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
      );
      expect(res.action).toBe('ignored_outside_viewport');
      current = res.vehicles;
    }
    expect(store.getStats().cachedCount).toBe(0);
    expect(store.getStats().timestampCount).toBe(1);

    // 3. Simulate 60 known vehicles that enter, become active, and exit viewport (past maxCached=15 & maxTimestamps=25)
    for (let i = 0; i < 60; i += 1) {
      const exitVehId = `known-exit-${i}`;
      const seeded: LiveVehicleTrackingView[] = [
        ...current,
        {
          ...baseSnapshot[0]!,
          vehicleId: exitVehId,
          registrationNumber: `MH14-EX-${i}`,
          telemetry: {
            ...baseSnapshot[0]!.telemetry!,
            vehicleId: exitVehId,
            latitude: 19.076,
            longitude: 72.8777,
            recordedAt: new Date(Date.parse('2026-12-07T10:10:00.000Z') + i * 2000).toISOString(),
          },
        },
      ];
      const exited = store.reconcile(
        seeded,
        {
          ...seeded[1]!.telemetry!,
          latitude: 18.4,
          longitude: 73.9, // Exits bounds
          recordedAt: new Date(Date.parse('2026-12-07T10:10:01.000Z') + i * 2000).toISOString(),
        },
        { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
      );
      expect(exited.action).toBe('removed_left_viewport');
      current = exited.vehicles;
    }

    // Active vehicle stays pinned, caches respect strict upper bounds, and evictions occurred cleanly
    const stats = store.getStats();
    expect(stats.cachedCount).toBeLessThanOrEqual(15);
    expect(stats.timestampCount).toBeLessThanOrEqual(25);
    expect(stats.evictionCount).toBeGreaterThan(0);
    expect(store.hasTimestampFor('veh-1')).toBe(true);
    expect(store.hasTimestampFor('known-exit-59')).toBe(true);

    // 4. Delayed packet for EVEN an evicted exited vehicle (known-exit-0) MUST NOT reappear via retiredFloorMs guard
    const staleEvicted = store.reconcile(
      current,
      {
        vehicleId: 'known-exit-0',
        deviceId: 'dev-ex-0',
        deviceIdentifier: 'HW-EX-0',
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 35,
        heading: 0,
        ignitionOn: true,
        odometerKm: 100,
        accuracyMeters: 5,
        recordedAt: '2026-12-07T10:10:00.000Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
        connectionStatus: DeviceConnectionStatus.ONLINE,
      },
      { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
    );
    expect(staleEvicted.action).toBe('ignored_stale');
    expect(staleEvicted.needsRefresh).toBe(false);

    // 5. Delayed packet for retained recent exit (known-exit-59) MUST also be rejected
    const staleRecent = store.reconcile(
      current,
      {
        vehicleId: 'known-exit-59',
        deviceId: 'dev-ex-59',
        deviceIdentifier: 'HW-EX-59',
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 35,
        heading: 0,
        ignitionOn: true,
        odometerKm: 100,
        accuracyMeters: 5,
        recordedAt: '2026-12-07T10:11:00.000Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
        connectionStatus: DeviceConnectionStatus.ONLINE,
      },
      { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
    );
    expect(staleRecent.action).toBe('ignored_stale');

    // 6. Org switch clear() resets all caches & ordering state completely
    store.clear();
    expect(store.getStats()).toEqual({
      cachedCount: 0,
      timestampCount: 0,
      activeCount: 0,
      retiredFloorMs: -Infinity,
      evictionCount: 0,
    });
  });
});
