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
  isValidOrganizationId,
  MAX_CACHED_TELEMETRY_ENTRIES,
  MAX_HIGH_WATER_TIMESTAMP_ENTRIES,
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
        organizationId: 'org-1',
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
          organizationId: 'org-1',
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
            organizationId: 'org-1',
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
          organizationId: 'org-1',
          latitude: 18.4,
          longitude: 73.9, // Exits bounds
          recordedAt: new Date(Date.parse('2026-12-07T10:10:01.000Z') + i * 2000).toISOString(),
        },
        { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
      );
      expect(exited.action).toBe('removed_left_viewport');
      current = exited.vehicles;
    }

    // Caches respect strict upper bounds, evictions occurred cleanly, and recent exit (known-exit-59) stays protected per-vehicle
    const stats = store.getStats();
    expect(stats.cachedCount).toBeLessThanOrEqual(15);
    expect(stats.timestampCount).toBeLessThanOrEqual(25);
    expect(stats.evictionCount).toBeGreaterThan(0);
    expect(store.hasTimestampFor('known-exit-59')).toBe(true);

    // 4. Once known-exit-0 was evicted from BOTH caches (>25 capacity), delayed WS cannot fabricate state
    //    (requires authoritative server refresh) and pre-exit HTTP snapshot CANNOT resurrect it!
    const delayedAfterFullEviction = store.reconcile(
      current,
      {
        vehicleId: 'known-exit-0',
        organizationId: 'org-1',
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
    expect(delayedAfterFullEviction.vehicles).toBe(current);
    expect(delayedAfterFullEviction.action).toBe('entered_viewport_needs_fetch');
    expect(delayedAfterFullEviction.needsRefresh).toBe(true);

    // 5. Delayed packet for retained recent exit (known-exit-59) MUST be rejected strictly per-vehicle
    const staleRecent = store.reconcile(
      current,
      {
        vehicleId: 'known-exit-59',
        organizationId: 'org-1',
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

    // 6. Org switch clear() resets all caches & ordering state completely while advancing organizationEpoch
    store.clear();
    expect(store.getStats()).toEqual({
      cachedCount: 0,
      timestampCount: 0,
      activeCount: 0,
      evictionCount: 0,
      exitRevision: 0,
      organizationEpoch: 1,
    });
  });

  it('C-19 hard bounds: never exceeds 500 cached or 2,000 high-water entries with >500 and >2,000 active vehicles, handles repeated updates, stale post-eviction events, and snapshot reconciliation', () => {
    const store = createTelemetryRetentionStore();
    expect(store.getLimits()).toEqual({
      maxCachedEntries: MAX_CACHED_TELEMETRY_ENTRIES,
      maxTimestampEntries: MAX_HIGH_WATER_TIMESTAMP_ENTRIES,
    });

    // 1. Seed 2,400 active vehicles (> 500 cached limit and > 2,000 timestamp limit)
    const largeFleet: LiveVehicleTrackingView[] = Array.from({ length: 2400 }, (_, i) => {
      const ts = new Date(Date.parse('2026-12-08T08:00:00.000Z') + i * 1000).toISOString();
      return {
        ...baseSnapshot[0]!,
        vehicleId: `active-${i}`,
        registrationNumber: `MH12-A-${i}`,
        lastUpdatedAt: ts,
        telemetry: {
          ...baseSnapshot[0]!.telemetry!,
          vehicleId: `active-${i}`,
          organizationId: 'org-1',
          deviceId: `dev-${i}`,
          deviceIdentifier: `HW-${i}`,
          recordedAt: ts,
        },
      };
    });

    let current = store.mergeSnapshot(largeFleet, { viewportMode: false });
    expect(current).toHaveLength(2400);
    expect(store.getStats().cachedCount).toBe(0);
    expect(store.getStats().timestampCount).toBe(MAX_HIGH_WATER_TIMESTAMP_ENTRIES);
    expect(store.getStats().timestampCount).toBeLessThanOrEqual(2000);
    expect(store.getStats().evictionCount).toBeGreaterThanOrEqual(400);

    // 2. Stream WS updates across ALL 2,400 active vehicles (> 500 & > 2,000!) -> limits NEVER exceeded
    for (let i = 0; i < 2400; i += 1) {
      const nextTs = new Date(Date.parse('2026-12-08T10:00:00.000Z') + i * 1000).toISOString();
      const res = store.reconcile(
        current,
        {
          ...current[i]!.telemetry!,
          speedKmh: 55 + (i % 20),
          recordedAt: nextTs,
        },
        { viewportMode: false, expectedOrganizationId: 'org-1' },
      );
      expect(res.action).toBe('updated_existing');
      current = res.vehicles;
      expect(store.getStats().cachedCount).toBeLessThanOrEqual(MAX_CACHED_TELEMETRY_ENTRIES);
      expect(store.getStats().timestampCount).toBeLessThanOrEqual(MAX_HIGH_WATER_TIMESTAMP_ENTRIES);
    }

    expect(store.getStats().cachedCount).toBe(MAX_CACHED_TELEMETRY_ENTRIES);
    expect(store.getStats().timestampCount).toBe(MAX_HIGH_WATER_TIMESTAMP_ENTRIES);
    expect(store.hasCachedVehicle('active-0')).toBe(false);
    expect(store.hasCachedVehicle('active-2399')).toBe(true);
    expect(store.hasTimestampFor('active-0')).toBe(false);
    expect(store.hasTimestampFor('active-2399')).toBe(true);

    // 3. Repeated telemetry events for the SAME active vehicle keep size bounded (zero bloat) and update MRU position
    for (let j = 0; j < 200; j += 1) {
      const repeatTs = new Date(Date.parse('2026-12-08T12:00:00.000Z') + j * 1000).toISOString();
      const rep = store.reconcile(
        current,
        {
          ...current[0]!.telemetry!,
          speedKmh: 70 + (j % 10),
          recordedAt: repeatTs,
        },
        { viewportMode: false, expectedOrganizationId: 'org-1' },
      );
      expect(rep.action).toBe('updated_existing');
      current = rep.vehicles;
    }
    expect(store.getStats().cachedCount).toBe(MAX_CACHED_TELEMETRY_ENTRIES);
    expect(store.getStats().timestampCount).toBe(MAX_HIGH_WATER_TIMESTAMP_ENTRIES);
    expect(store.hasCachedVehicle('active-0')).toBe(true);
    expect(store.hasTimestampFor('active-0')).toBe(true);

    // 4. Stale telemetry event targeting an EVICTED active vehicle (active-50) MUST still be rejected cleanly!
    const staleForEvictedActive = store.reconcile(
      current,
      {
        ...current[50]!.telemetry!,
        latitude: 11.11,
        speedKmh: 5,
        recordedAt: '2026-12-08T09:00:00.000Z',
      },
      { viewportMode: false, expectedOrganizationId: 'org-1' },
    );
    expect(staleForEvictedActive.action).toBe('ignored_stale');
    expect(staleForEvictedActive.vehicles[50]!.telemetry?.speedKmh).not.toBe(5);

    // 5. Snapshot reconciliation:
    //    - active-100 had fresher WS update (10:01:40, evicted from 500-cap cache) vs stale HTTP snapshot (08:01:40) -> preserved via currentVehicles!
    //    - active-2399 had fresher WS update settled when HTTP snapshot catches up (11:00:00 >= 10:39:59) -> pruned from cachedRealtime!
    const snapshotCatchup = largeFleet.map((item, idx) => {
      if (idx === 2399) {
        return {
          ...item,
          telemetry: {
            ...item.telemetry!,
            speedKmh: 88,
            recordedAt: '2026-12-08T11:00:00.000Z',
          },
        };
      }
      return item;
    });

    const reconciled = store.mergeSnapshot(snapshotCatchup, {
      viewportMode: false,
      currentVehicles: current,
    });
    expect(reconciled[100]!.telemetry?.recordedAt).toBe(
      new Date(Date.parse('2026-12-08T10:00:00.000Z') + 100 * 1000).toISOString(),
    );
    expect(reconciled[2399]!.telemetry?.speedKmh).toBe(88);
    expect(store.hasCachedVehicle('active-2399')).toBe(false);
    expect(store.getStats().cachedCount).toBeLessThanOrEqual(MAX_CACHED_TELEMETRY_ENTRIES);
    expect(store.getStats().timestampCount).toBeLessThanOrEqual(MAX_HIGH_WATER_TIMESTAMP_ENTRIES);
  });

  it('C-20: strictly rejects missing, null, empty, invalid-format, and cross-tenant organization IDs before mutating state or caches', () => {
    expect(isValidOrganizationId('org-1')).toBe(true);
    expect(isValidOrganizationId('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(isValidOrganizationId('')).toBe(false);
    expect(isValidOrganizationId('   ')).toBe(false);
    expect(isValidOrganizationId(null)).toBe(false);
    expect(isValidOrganizationId(undefined)).toBe(false);
    expect(isValidOrganizationId('../org-1')).toBe(false);
    expect(isValidOrganizationId('org 1')).toBe(false);

    const store = createTelemetryRetentionStore();
    const initial = store.mergeSnapshot(baseSnapshot, {
      viewportMode: true,
      viewportBounds: bounds,
    });
    const beforeStats = store.getStats();

    const invalidOrgs: Array<{ label: string; org: unknown; expectedAction: 'ignored_invalid_organization' | 'ignored_cross_tenant' }> = [
      { label: 'missing', org: undefined, expectedAction: 'ignored_invalid_organization' },
      { label: 'null', org: null, expectedAction: 'ignored_invalid_organization' },
      { label: 'empty string', org: '', expectedAction: 'ignored_invalid_organization' },
      { label: 'whitespace string', org: '   ', expectedAction: 'ignored_invalid_organization' },
      { label: 'invalid format path', org: '../org-1', expectedAction: 'ignored_invalid_organization' },
      { label: 'invalid format spaces', org: 'org 1', expectedAction: 'ignored_invalid_organization' },
      { label: 'different org', org: 'org-2', expectedAction: 'ignored_cross_tenant' },
    ];

    for (const testCase of invalidOrgs) {
      const payload = {
        ...baseSnapshot[0]!.telemetry!,
        vehicleId: 'veh-intruder',
        latitude: 19.09,
        longitude: 72.89,
        recordedAt: '2026-12-08T10:30:00.000Z',
        organizationId: testCase.org,
      } as unknown as NormalizedTelemetry;

      const res = store.reconcile(initial, payload, {
        viewportMode: true,
        viewportBounds: bounds,
        expectedOrganizationId: 'org-1',
      });

      expect(res.action, testCase.label).toBe(testCase.expectedAction);
      expect(res.needsRefresh, testCase.label).toBe(false);
      expect(res.vehicles, testCase.label).toBe(initial);
      expect(store.hasCachedVehicle('veh-intruder'), testCase.label).toBe(false);
      expect(store.hasTimestampFor('veh-intruder'), testCase.label).toBe(false);
    }

    expect(store.getStats()).toEqual(beforeStats);

    // Also validate strict UUID org format enforcement when session uses a UUID organization ID
    const uuidExpected = '11111111-1111-4111-8111-111111111111';
    const nonUuidIncoming = store.reconcile(
      initial,
      {
        ...baseSnapshot[0]!.telemetry!,
        organizationId: 'org-1',
        speedKmh: 77,
        recordedAt: '2026-12-08T10:31:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: uuidExpected },
    );
    expect(nonUuidIncoming.action).toBe('ignored_invalid_organization');
    expect(nonUuidIncoming.vehicles).toBe(initial);

    // Correct matching organization ID is accepted cleanly
    const validRes = store.reconcile(
      initial,
      {
        ...baseSnapshot[0]!.telemetry!,
        organizationId: 'org-1',
        speedKmh: 78,
        recordedAt: '2026-12-08T10:32:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
    );
    expect(validRes.action).toBe('updated_in_viewport');
    expect(validRes.vehicles[0]!.telemetry?.speedKmh).toBe(78);
  });

  it('C-19 viewport exit, cache eviction, and re-entry: prevents stale snapshot resurrection while allowing valid newer re-entry and clearing cleanly on org switch', () => {
    const store = createTelemetryRetentionStore(); // Genuine production 500 / 2,000 defaults
    const anchor = {
      ...baseSnapshot[0]!,
      vehicleId: 'veh-anchor',
      registrationNumber: 'MH12-ANC',
      telemetry: {
        ...baseSnapshot[0]!.telemetry!,
        vehicleId: 'veh-anchor',
        organizationId: 'org-1',
        recordedAt: '2026-12-08T09:50:00.000Z',
      },
    };
    const transient = {
      ...baseSnapshot[0]!,
      vehicleId: 'veh-transient',
      registrationNumber: 'MH12-TRN',
      telemetry: {
        ...baseSnapshot[0]!.telemetry!,
        vehicleId: 'veh-transient',
        organizationId: 'org-1',
        recordedAt: '2026-12-08T10:00:00.000Z',
      },
    };

    let current = store.mergeSnapshot([anchor, transient], {
      viewportMode: true,
      viewportBounds: bounds,
    });
    expect(current).toHaveLength(2);

    // 1. veh-transient exits viewport at 10:05
    const exitRes = store.reconcile(
      current,
      {
        ...transient.telemetry!,
        latitude: 18.4,
        longitude: 73.9,
        recordedAt: '2026-12-08T10:05:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
    );
    expect(exitRes.action).toBe('removed_left_viewport');
    current = exitRes.vehicles;
    expect(current).toHaveLength(1);

    // 2. Overflow 500-cap cachedRealtime with 520 active vehicle updates (keeps cachedCount <= 500 and evicts veh-transient's cached exit payload)
    const manyActive = Array.from({ length: 520 }, (_, i) => ({
      ...baseSnapshot[0]!,
      vehicleId: `peer-${i}`,
      registrationNumber: `MH12-P-${i}`,
      telemetry: {
        ...baseSnapshot[0]!.telemetry!,
        vehicleId: `peer-${i}`,
        organizationId: 'org-1',
        recordedAt: '2026-12-08T10:01:00.000Z',
      },
    }));
    current = [...current, ...manyActive];
    for (let i = 0; i < 520; i += 1) {
      const upd = store.reconcile(
        current,
        {
          ...manyActive[i]!.telemetry!,
          speedKmh: 60 + (i % 5),
          recordedAt: new Date(Date.parse('2026-12-08T10:06:00.000Z') + i * 1000).toISOString(),
        },
        { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
      );
      current = upd.vehicles;
    }
    expect(store.getStats().cachedCount).toBe(MAX_CACHED_TELEMETRY_ENTRIES);
    expect(store.hasCachedVehicle('veh-transient')).toBe(false);
    expect(store.hasTimestampFor('veh-transient')).toBe(true);

    // 3. Stale in-flight HTTP viewport snapshot returning veh-transient at 10:04 (< 10:05) MUST NOT resurrect it!
    const afterStaleSnapshot = store.mergeSnapshot([anchor, transient], {
      viewportMode: true,
      viewportBounds: bounds,
      currentVehicles: current,
    });
    expect(afterStaleSnapshot.some((v) => v.vehicleId === 'veh-transient')).toBe(false);

    // 4. Stale WS event at 10:03 inside bounds MUST be rejected
    const staleReentry = store.reconcile(
      afterStaleSnapshot,
      {
        ...transient.telemetry!,
        latitude: 19.08,
        longitude: 72.88,
        recordedAt: '2026-12-08T10:03:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
    );
    expect(staleReentry.action).toBe('ignored_stale');
    expect(staleReentry.needsRefresh).toBe(false);

    // 5. Valid NEWER re-entry at 10:20 triggers refresh & allows veh-transient back into active viewport
    const validReentry = store.reconcile(
      afterStaleSnapshot,
      {
        ...transient.telemetry!,
        latitude: 19.082,
        longitude: 72.882,
        speedKmh: 64,
        recordedAt: '2026-12-08T10:20:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
    );
    expect(validReentry.action).toBe('entered_viewport_needs_fetch');
    expect(validReentry.needsRefresh).toBe(true);

    const reconciledReentry = store.mergeSnapshot([anchor, transient], {
      viewportMode: true,
      viewportBounds: bounds,
      currentVehicles: validReentry.vehicles,
    });
    const reentered = reconciledReentry.find((v) => v.vehicleId === 'veh-transient');
    expect(reentered?.telemetry?.recordedAt).toBe('2026-12-08T10:20:00.000Z');
    expect(reentered?.telemetry?.speedKmh).toBe(64);

    // 6. Switching organizations clears all cached telemetry & high-water timestamps
    store.clear();
    expect(store.getStats().cachedCount).toBe(0);
    expect(store.getStats().timestampCount).toBe(0);
  });

  it('C-19 full eviction & isolation: exited vehicle evicted from both caches cannot be resurrected by older snapshot token, while unrelated earlier-timestamp vehicles remain accepted', () => {
    const store = createTelemetryRetentionStore({
      maxCachedEntries: 2,
      maxTimestampEntries: 3,
    });

    const vehA = {
      ...baseSnapshot[0]!,
      vehicleId: 'veh-A',
      registrationNumber: 'MH12-A',
      telemetry: {
        ...baseSnapshot[0]!.telemetry!,
        vehicleId: 'veh-A',
        organizationId: 'org-1',
        recordedAt: '2026-12-08T10:00:00.000Z',
      },
    };
    const vehAnchor = {
      ...baseSnapshot[0]!,
      vehicleId: 'veh-Anchor',
      registrationNumber: 'MH12-ANC',
      telemetry: {
        ...baseSnapshot[0]!.telemetry!,
        vehicleId: 'veh-Anchor',
        organizationId: 'org-1',
        recordedAt: '2026-12-08T10:00:00.000Z',
      },
    };

    // 1. Vehicle A and Anchor are visible; an HTTP snapshot request begins before Vehicle A exits
    let current = store.mergeSnapshot([vehA, vehAnchor], {
      viewportMode: true,
      viewportBounds: bounds,
    });
    const stalePreExitSnapshotToken = store.beginSnapshotRequest();
    expect(current.map((v) => v.vehicleId)).toEqual(['veh-A', 'veh-Anchor']);

    // 2. Vehicle A exits the viewport at 12:00:00 (later timestamp)
    const exitA = store.reconcile(
      current,
      {
        ...vehA.telemetry!,
        latitude: 18.4,
        longitude: 73.9,
        recordedAt: '2026-12-08T12:00:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
    );
    expect(exitA.action).toBe('removed_left_viewport');
    current = exitA.vehicles;
    expect(current.some((v) => v.vehicleId === 'veh-A')).toBe(false);

    // 3. & 4. Simultaneous updates for 4 other vehicles (maxCached=2, maxTimestamp=3) evict BOTH
    //    Vehicle A's cached telemetry AND Vehicle A's high-water timestamp entry!
    for (const id of ['veh-P1', 'veh-P2', 'veh-P3', 'veh-P4']) {
      const peerSeed = {
        ...baseSnapshot[0]!,
        vehicleId: id,
        registrationNumber: `MH12-${id}`,
        telemetry: {
          ...baseSnapshot[0]!.telemetry!,
          vehicleId: id,
          organizationId: 'org-1',
          recordedAt: '2026-12-08T10:01:00.000Z',
        },
      };
      const upd = store.reconcile(
        [...current, peerSeed],
        {
          ...peerSeed.telemetry!,
          speedKmh: 58,
          recordedAt: '2026-12-08T12:05:00.000Z',
        },
        { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
      );
      current = upd.vehicles;
    }

    expect(store.hasCachedVehicle('veh-A')).toBe(false);
    expect(store.hasTimestampFor('veh-A')).toBe(false);
    expect(store.getStats().cachedCount).toBe(2);
    expect(store.getStats().timestampCount).toBe(3);

    // 5. Older HTTP snapshot (captured before Vehicle A exited) arrives containing Vehicle A -> MUST NOT reappear!
    const preExitMerge = store.mergeSnapshotWithMeta([vehA, vehAnchor], {
      viewportMode: true,
      viewportBounds: bounds,
      currentVehicles: current,
      snapshotToken: stalePreExitSnapshotToken,
    });
    expect(preExitMerge.supersededByExit).toBe(true);
    expect(preExitMerge.vehicles.some((v) => v.vehicleId === 'veh-A')).toBe(false);
    current = preExitMerge.vehicles;

    // 6. Unrelated valid new Vehicle B with an EARLIER timestamp (11:00:00 < Vehicle A's 12:00:00!)
    //    MUST NOT be rejected by any global timestamp watermark!
    const vehB = store.reconcile(
      current,
      {
        ...baseSnapshot[0]!.telemetry!,
        vehicleId: 'veh-B',
        organizationId: 'org-1',
        latitude: 19.085,
        longitude: 72.885,
        speedKmh: 47,
        recordedAt: '2026-12-08T11:00:00.000Z',
      },
      { viewportMode: true, viewportBounds: bounds, expectedOrganizationId: 'org-1' },
    );
    expect(vehB.action).toBe('entered_viewport_needs_fetch');
    expect(vehB.needsRefresh).toBe(true);

    // 7. New post-exit server snapshot confirms Vehicle B (without Vehicle A) -> reconciles cleanly
    const postExitToken = store.beginSnapshotRequest();
    const vehBView = {
      ...baseSnapshot[0]!,
      vehicleId: 'veh-B',
      registrationNumber: 'MH12-B',
      telemetry: {
        ...baseSnapshot[0]!.telemetry!,
        vehicleId: 'veh-B',
        organizationId: 'org-1',
        latitude: 19.085,
        longitude: 72.885,
        speedKmh: 47,
        recordedAt: '2026-12-08T11:00:00.000Z',
      },
    };
    const postExitMerge = store.mergeSnapshotWithMeta([vehAnchor, vehBView], {
      viewportMode: true,
      viewportBounds: bounds,
      currentVehicles: current,
      snapshotToken: postExitToken,
    });
    expect(postExitMerge.supersededByExit).toBe(false);
    expect(postExitMerge.vehicles.map((v) => v.vehicleId)).toEqual(['veh-Anchor', 'veh-B']);
  });
});
