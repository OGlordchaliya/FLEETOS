import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DeviceConnectionStatus,
  GeofenceShapeType,
  GeofenceZoneType,
  TelemetryDataSource,
  type GeofenceView,
  type LiveVehicleTrackingView,
  type NormalizedTelemetry,
} from '@fleetos/shared-types';

const mockState = vi.hoisted(() => {
  type Handler = (evt: unknown) => void;
  const instances: MockMap[] = [];
  let throwOnConstruct = false;

  class MockPopup {
    lngLat: [number, number] | null = null;
    domContent: HTMLElement | null = null;
    removed = false;

    setLngLat(coords: [number, number]) {
      this.lngLat = coords;
      return this;
    }
    setDOMContent(node: HTMLElement) {
      this.domContent = node;
      return this;
    }
    addTo() {
      return this;
    }
    remove() {
      this.removed = true;
    }
  }

  class MockMap {
    handlers = new Map<string, Set<Handler>>();
    layerHandlers = new Map<string, Map<string, Set<Handler>>>();
    sources = new Map<string, { data: unknown; setData: ReturnType<typeof vi.fn>; getClusterExpansionZoom: ReturnType<typeof vi.fn> }>();
    layers = new Map<string, unknown>();
    filters = new Map<string, unknown>();
    controls: unknown[] = [];
    easeTo = vi.fn();
    fitBounds = vi.fn();
    resize = vi.fn();
    remove = vi.fn();
    getCanvas = () => ({ style: { cursor: '' } });
    getBounds = () => ({
      getWest: () => 72.7,
      getSouth: () => 18.9,
      getEast: () => 73.1,
      getNorth: () => 19.3,
    });

    constructor(public readonly options: unknown) {
      if (throwOnConstruct) {
        throwOnConstruct = false;
        throw new Error('WebGL unavailable');
      }
      instances.push(this);
    }

    addControl(ctrl: unknown) {
      this.controls.push(ctrl);
    }

    on(event: string, layerOrCb: string | Handler, maybeCb?: Handler) {
      if (typeof layerOrCb === 'string' && maybeCb) {
        if (!this.layerHandlers.has(layerOrCb)) {
          this.layerHandlers.set(layerOrCb, new Map());
        }
        const byEvent = this.layerHandlers.get(layerOrCb)!;
        if (!byEvent.has(event)) byEvent.set(event, new Set());
        byEvent.get(event)!.add(maybeCb);
      } else if (typeof layerOrCb === 'function') {
        if (!this.handlers.has(event)) this.handlers.set(event, new Set());
        this.handlers.get(event)!.add(layerOrCb);
      }
    }

    off(event: string, cb: Handler) {
      this.handlers.get(event)?.delete(cb);
    }

    emit(event: string, payload?: unknown) {
      for (const h of this.handlers.get(event) ?? []) {
        h(payload);
      }
    }

    emitLayer(layerId: string, event: string, payload: unknown) {
      const set = this.layerHandlers.get(layerId)?.get(event);
      for (const h of set ?? []) {
        h(payload);
      }
    }

    addSource(id: string, spec: { data: unknown }) {
      const sourceObj = {
        data: spec.data,
        setData: vi.fn((next: unknown) => {
          sourceObj.data = next;
        }),
        getClusterExpansionZoom: vi.fn().mockResolvedValue(14),
      };
      this.sources.set(id, sourceObj);
    }

    getSource(id: string) {
      return this.sources.get(id);
    }

    addLayer(spec: { id: string }) {
      this.layers.set(spec.id, spec);
    }

    getLayer(id: string) {
      return this.layers.get(id);
    }

    setFilter(layerId: string, filter: unknown) {
      this.filters.set(layerId, filter);
    }
  }

  return {
    instances,
    popups: [] as MockPopup[],
    setThrowNextConstruct(v: boolean) {
      throwOnConstruct = v;
    },
    MockMap,
    MockPopup,
  };
});

vi.mock('maplibre-gl', () => ({
  Map: mockState.MockMap,
  NavigationControl: class MockNavControl {},
  ScaleControl: class MockScaleControl {},
  setWorkerUrl: vi.fn(),
  Popup: class TrackedPopup extends mockState.MockPopup {
    constructor() {
      super();
      mockState.popups.push(this);
    }
  },
}));

vi.mock('maplibre-gl/dist/maplibre-gl.css', () => ({}));

import { FleetMapPanel, buildVehiclePopupNode } from '../src/components/map/FleetMapPanel';

describe('FleetMapPanel — Real MapLibre GL JS Lifecycle, Markers, Clustering, Route Playback & Cleanup', () => {
  beforeEach(() => {
    mockState.instances.length = 0;
    mockState.popups.length = 0;
    mockState.setThrowNextConstruct(false);
  });

  afterEach(() => {
    cleanup();
  });

  const sampleVehicles: LiveVehicleTrackingView[] = [
    {
      vehicleId: 'veh-1',
      registrationNumber: 'MH12-0001',
      vehicleName: 'Freightliner 1',
      vehicleType: 'HEAVY_TRUCK',
      assignedDriverName: 'Ravi Kumar',
      activeTrip: {
        id: 'trip-1',
        status: 'IN_PROGRESS',
        origin: 'Mumbai',
        destination: 'Nashik',
      },
      lastUpdatedAt: '2026-12-07T10:00:00Z',
      connectionStatus: DeviceConnectionStatus.ONLINE,
      isSimulated: false,
      dataSource: TelemetryDataSource.WEBHOOK,
      telemetry: {
        vehicleId: 'veh-1',
        deviceId: 'dev-1',
        deviceIdentifier: 'HW-1',
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 58,
        heading: 45,
        ignitionOn: true,
        odometerKm: 42100,
        accuracyMeters: 4,
        recordedAt: '2026-12-07T10:00:00Z',
        dataSource: TelemetryDataSource.WEBHOOK,
        isSimulated: false,
        connectionStatus: DeviceConnectionStatus.ONLINE,
      },
    },
    {
      vehicleId: 'veh-2',
      registrationNumber: 'MH12-SIM2',
      vehicleName: '<script>alert(1)</script>Truck',
      vehicleType: 'VAN',
      assignedDriverName: null,
      activeTrip: null,
      lastUpdatedAt: '2026-12-07T09:59:00Z',
      connectionStatus: DeviceConnectionStatus.ONLINE,
      isSimulated: true,
      dataSource: TelemetryDataSource.SIMULATOR,
      telemetry: {
        vehicleId: 'veh-2',
        deviceId: 'dev-2',
        deviceIdentifier: 'SIM-2',
        latitude: 19.079,
        longitude: 72.881,
        speedKmh: 40,
        heading: 90,
        ignitionOn: true,
        odometerKm: null,
        accuracyMeters: null,
        recordedAt: '2026-12-07T09:59:00Z',
        dataSource: TelemetryDataSource.SIMULATOR,
        isSimulated: true,
        connectionStatus: DeviceConnectionStatus.ONLINE,
      },
    },
  ];

  const sampleGeofences: GeofenceView[] = [
    {
      id: 'gf-1',
      organizationId: 'org-1',
      name: 'Mumbai Hub',
      zoneType: GeofenceZoneType.DEPOT,
      shapeType: GeofenceShapeType.CIRCLE,
      centerLat: 19.076,
      centerLng: 72.8777,
      radiusMeters: 500,
      polygonPoints: null,
      isEnabled: true,
      assignedVehicleIds: ['veh-1'],
      createdAt: '2026-12-07T00:00:00Z',
    },
  ];

  it('initializes MapLibre map, controls, clustered sources, handles selection & cluster zoom, updates incrementally without re-creating Map, and cleans up on unmount', async () => {
    const onSelectVehicle = vi.fn();
    const { rerender, unmount } = render(
      <FleetMapPanel
        vehicles={sampleVehicles}
        geofences={sampleGeofences}
        selectedVehicleId={null}
        onSelectVehicle={onSelectVehicle}
      />,
    );

    expect(mockState.instances).toHaveLength(1);
    const map = mockState.instances[0]!;
    expect(map.controls).toHaveLength(2); // NavigationControl + ScaleControl

    // Trigger MapLibre load event -> attaches clustered sources & layers cleanly
    map.emit('load');
    expect(map.sources.has('fleetos-vehicles')).toBe(true);
    expect(map.sources.has('fleetos-geofences')).toBe(true);
    expect(map.sources.has('fleetos-route')).toBe(true);
    expect(map.fitBounds).toHaveBeenCalledTimes(1);

    // Click cluster -> calls getClusterExpansionZoom & easeTo without recreating map
    map.emitLayer('fleetos-vehicle-clusters', 'click', {
      features: [
        {
          geometry: { type: 'Point', coordinates: [72.879, 19.077] },
          properties: { cluster_id: 42 },
        },
      ],
    });
    await waitFor(() => {
      expect(map.easeTo).toHaveBeenCalledWith({ center: [72.879, 19.077], zoom: 14 });
    });

    // Click vehicle marker -> propagates onSelectVehicle callback
    map.emitLayer('fleetos-vehicle-points', 'click', {
      features: [{ properties: { vehicleId: 'veh-1' } }],
    });
    expect(onSelectVehicle).toHaveBeenCalledWith('veh-1');

    // Incremental telemetry update + route playback cursor rerender MUST NOT recreate MapLibre instance
    const updatedVehicles: LiveVehicleTrackingView[] = [
      {
        ...sampleVehicles[0]!,
        lastUpdatedAt: '2026-12-07T10:02:00Z',
        telemetry: {
          ...sampleVehicles[0]!.telemetry!,
          latitude: 19.085,
          longitude: 72.885,
          speedKmh: 64,
          recordedAt: '2026-12-07T10:02:00Z',
        },
      },
      sampleVehicles[1]!,
    ];
    const routePts: NormalizedTelemetry[] = [
      { ...sampleVehicles[0]!.telemetry!, latitude: 19.06, longitude: 72.86, recordedAt: '2026-12-07T09:50:00Z' },
      { ...sampleVehicles[0]!.telemetry!, latitude: 19.076, longitude: 72.8777, recordedAt: '2026-12-07T10:00:00Z' },
    ];
    rerender(
      <FleetMapPanel
        vehicles={updatedVehicles}
        geofences={sampleGeofences}
        selectedVehicleId="veh-1"
        onSelectVehicle={onSelectVehicle}
        routePoints={routePts}
        playbackPoint={routePts[0]}
      />,
    );

    expect(mockState.instances).toHaveLength(1);
    expect(map.sources.get('fleetos-vehicles')?.setData).toHaveBeenCalled();
    expect(map.sources.get('fleetos-route')?.setData).toHaveBeenCalled();
    expect(map.sources.get('fleetos-playback-cursor')?.setData).toHaveBeenCalled();
    expect(mockState.popups.length).toBeGreaterThanOrEqual(1);

    const lastPopup = mockState.popups[mockState.popups.length - 1]!;
    expect(lastPopup.domContent?.textContent).toContain('MH12-0001');
    expect(lastPopup.domContent?.textContent).toContain('Ravi Kumar');
    expect(lastPopup.domContent?.textContent).toContain('Mumbai → Nashik (IN_PROGRESS)');

    unmount();
    expect(map.remove).toHaveBeenCalledTimes(1);
  });

  it('escapes untrusted vehicle names in DOM popups cleanly and displays WebGL/tile error recovery UI', () => {
    const popupNode = buildVehiclePopupNode(sampleVehicles[1]!);
    expect(popupNode.querySelectorAll('script')).toHaveLength(0);
    expect(popupNode.textContent).toContain('SIMULATED TELEMETRY');
    expect(popupNode.textContent).toContain('<script>alert(1)</script>Truck');

    mockState.setThrowNextConstruct(true);
    render(<FleetMapPanel vehicles={sampleVehicles} />);
    expect(screen.getByText(/Map initialization failed: WebGL unavailable/i)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Retry Map Init/i }));
    expect(mockState.instances).toHaveLength(1);
  });
});
