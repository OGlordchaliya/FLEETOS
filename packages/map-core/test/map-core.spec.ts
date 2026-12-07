import { describe, expect, it } from 'vitest';
import {
  circleGeofenceToPolygonRing,
  computeBoundsForPositions,
  DEFAULT_OSM_TILE_URL,
  geofencesToGeoJsonFeatureCollection,
  resolveMapStyleConfig,
  telemetryHistoryToRouteGeoJson,
  vehiclesToGeoJsonFeatureCollection,
} from '../src/index';

describe('@fleetos/map-core — Provider Config & Spatial GeoJSON Builders', () => {
  it('resolves default OpenStreetMap MapLibre raster style with attribution and blocks secret URLs', () => {
    const defaultCfg = resolveMapStyleConfig();
    expect(defaultCfg.provider).toBe('maplibre_osm');
    expect(defaultCfg.attribution).toContain('OpenStreetMap');
    expect(defaultCfg.warning).toBeNull();
    expect(typeof defaultCfg.style).toBe('object');
    if (typeof defaultCfg.style === 'object') {
      expect(defaultCfg.style.sources['osm_raster']?.tiles).toEqual([DEFAULT_OSM_TILE_URL]);
    }

    const secretRejected = resolveMapStyleConfig({
      provider: 'mapbox',
      styleUrl: 'https://api.mapbox.com/styles/v1/org/map?access_token=sk.secret123',
    });
    expect(secretRejected.provider).toBe('maplibre_osm');
    expect(secretRejected.warning).toContain('invalid or contains restricted token patterns');

    const mapboxNoStyle = resolveMapStyleConfig({ provider: 'mapbox' });
    expect(mapboxNoStyle.warning).toContain('requires a valid NEXT_PUBLIC_MAP_STYLE_URL');
    expect(typeof mapboxNoStyle.style).toBe('object');
  });

  it('converts persisted vehicles to GeoJSON Points in [lng, lat] order without fabricating missing metadata', () => {
    const fc = vehiclesToGeoJsonFeatureCollection([
      {
        vehicleId: 'veh-real',
        registrationNumber: 'MH12-REAL-1',
        vehicleName: 'Real Truck',
        vehicleType: 'TRUCK',
        assignedDriverName: 'Asha Patil',
        activeTrip: { id: 'trip-1', status: 'IN_PROGRESS', origin: 'Mumbai', destination: 'Pune' },
        connectionStatus: 'ONLINE',
        isSimulated: false,
        dataSource: 'WEBHOOK',
        lastUpdatedAt: '2026-12-07T09:00:00Z',
        telemetry: {
          latitude: 19.076,
          longitude: 72.8777,
          speedKmh: 52,
          heading: 180,
          recordedAt: '2026-12-07T09:00:00Z',
          isSimulated: false,
          dataSource: 'WEBHOOK',
          connectionStatus: 'ONLINE',
        },
      },
      {
        vehicleId: 'veh-null-island',
        registrationNumber: 'MH12-BAD',
        vehicleName: 'Uninitialized GPS',
        connectionStatus: 'ONLINE',
        isSimulated: false,
        dataSource: 'WEBHOOK',
        lastUpdatedAt: null,
        telemetry: {
          latitude: 0,
          longitude: 0,
          speedKmh: 0,
          heading: null,
          recordedAt: '2026-12-07T09:00:00Z',
          isSimulated: false,
          dataSource: 'WEBHOOK',
          connectionStatus: 'ONLINE',
        },
      },
      {
        vehicleId: 'veh-no-fix',
        registrationNumber: 'MH12-NONE',
        vehicleName: 'No Fix Yet',
        connectionStatus: 'UNCONFIGURED',
        isSimulated: false,
        dataSource: null,
        lastUpdatedAt: null,
        telemetry: null,
      },
    ]);

    expect(fc.features).toHaveLength(1);
    const feature = fc.features[0]!;
    expect(feature.geometry.coordinates).toEqual([72.8777, 19.076]);
    expect(feature.properties.assignedDriverName).toBe('Asha Patil');
    expect(feature.properties.activeTripSummary).toBe('Mumbai → Pune (IN_PROGRESS)');
    expect(feature.properties.isSimulated).toBe(false);
  });

  it('builds closed circle & polygon GeoJSON geometries and chronological route playback GeoJSON', () => {
    const circleRing = circleGeofenceToPolygonRing(19.076, 72.8777, 500, 32);
    expect(circleRing).toHaveLength(33);
    expect(circleRing[0]).toEqual(circleRing[32]);

    const geofences = geofencesToGeoJsonFeatureCollection([
      {
        id: 'gf-circle',
        name: 'Depot Circle',
        zoneType: 'DEPOT',
        shapeType: 'CIRCLE',
        centerLat: 19.076,
        centerLng: 72.8777,
        radiusMeters: 400,
        polygonPoints: null,
        isEnabled: true,
        assignedVehicleIds: ['veh-1'],
      },
      {
        id: 'gf-poly',
        name: 'Yard Poly',
        zoneType: 'RESTRICTED',
        shapeType: 'POLYGON',
        centerLat: null,
        centerLng: null,
        radiusMeters: null,
        polygonPoints: [
          { lat: 19.05, lng: 72.85 },
          { lat: 19.05, lng: 72.89 },
          { lat: 19.09, lng: 72.89 },
        ],
        isEnabled: true,
        assignedVehicleIds: [],
      },
    ]);

    expect(geofences.features).toHaveLength(2);
    const polyCoords = geofences.features[1]!.geometry.coordinates[0]!;
    expect(polyCoords).toHaveLength(4);
    expect(polyCoords[0]).toEqual(polyCoords[3]);

    const route = telemetryHistoryToRouteGeoJson([
      {
        latitude: 19.09,
        longitude: 72.89,
        speedKmh: 45,
        recordedAt: '2026-12-07T09:10:00Z',
        isSimulated: true,
      },
      {
        latitude: 19.076,
        longitude: 72.8777,
        speedKmh: 30,
        recordedAt: '2026-12-07T09:00:00Z',
        isSimulated: false,
      },
    ]);

    expect(route.containsSimulated).toBe(true);
    expect(route.lineFeatureCollection.features[0]?.geometry.coordinates).toEqual([
      [72.8777, 19.076],
      [72.89, 19.09],
    ]);
    expect(route.endpointFeatureCollection.features.map((f) => f.properties.role)).toEqual([
      'START',
      'END',
    ]);

    const bounds = computeBoundsForPositions([
      { lat: 19.076, lng: 72.8777 },
      { lat: 19.09, lng: 72.89 },
    ]);
    expect(bounds).toEqual([
      [72.8777, 19.076],
      [72.89, 19.09],
    ]);
  });
});
