/**
 * Provider-independent map abstraction layer, tile/style configuration, and RFC 7946 GeoJSON builders.
 * Map providers render geographic tiles and overlays only; live telemetry originates strictly from FleetOS backend APIs.
 */

export type MapProviderType = 'maplibre_osm' | 'mapbox' | 'google_maps';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface ViewportBounds {
  west: number;
  south: number;
  east: number;
  north: number;
}

export interface MapProviderCapabilities {
  provider: MapProviderType;
  supportsVectorTiles: boolean;
  supportsLiveTrafficOverlay: boolean;
  supportsDirectionsApi: boolean;
}

export interface MapAdapterConfig {
  provider: MapProviderType;
  styleUrl?: string;
  tileUrl?: string;
}

export interface MapProviderTerms {
  provider: MapProviderType;
  displayName: string;
  attribution: string;
  usageRestrictions: string;
}

export interface MapLibreRasterSourceSpec {
  type: 'raster';
  tiles: string[];
  tileSize: number;
  attribution: string;
  maxzoom?: number;
}

export interface MapLibreStyleSpec {
  version: 8;
  name: string;
  sources: Record<string, MapLibreRasterSourceSpec>;
  layers: Array<{
    id: string;
    type: 'raster';
    source: string;
    minzoom?: number;
    maxzoom?: number;
  }>;
}

export interface ResolvedMapStyleConfig {
  provider: MapProviderType;
  capabilities: MapProviderCapabilities;
  style: string | MapLibreStyleSpec;
  attribution: string;
  termsSummary: string;
  warning: string | null;
}

export interface GeoJsonPointGeometry {
  type: 'Point';
  coordinates: [number, number];
}

export interface GeoJsonLineStringGeometry {
  type: 'LineString';
  coordinates: [number, number][];
}

export interface GeoJsonPolygonGeometry {
  type: 'Polygon';
  coordinates: [number, number][][];
}

export interface GeoJsonFeature<G, P> {
  type: 'Feature';
  id?: string;
  geometry: G;
  properties: P;
}

export interface GeoJsonFeatureCollection<G, P> {
  type: 'FeatureCollection';
  features: Array<GeoJsonFeature<G, P>>;
}

export interface MapVehicleInput {
  vehicleId: string;
  registrationNumber: string;
  vehicleName: string;
  vehicleType?: string;
  assignedDriverName?: string | null;
  activeTrip?: {
    id: string;
    status: string;
    origin: string;
    destination: string;
  } | null;
  connectionStatus: string;
  isSimulated: boolean;
  dataSource: string | null;
  lastUpdatedAt: string | null;
  telemetry: {
    latitude: number;
    longitude: number;
    speedKmh: number;
    heading: number | null;
    recordedAt: string;
    isSimulated: boolean;
    dataSource: string;
    connectionStatus: string;
  } | null;
}

export interface VehicleGeoJsonProperties {
  vehicleId: string;
  registrationNumber: string;
  vehicleName: string;
  vehicleType: string;
  assignedDriverName: string;
  activeTripSummary: string;
  connectionStatus: string;
  speedKmh: number;
  recordedAt: string;
  latitude: number;
  longitude: number;
  isSimulated: boolean;
  dataSource: string;
}

export interface MapGeofenceInput {
  id: string;
  name: string;
  zoneType: string;
  shapeType: 'CIRCLE' | 'POLYGON' | string;
  centerLat: number | null;
  centerLng: number | null;
  radiusMeters: number | null;
  polygonPoints: readonly LatLng[] | null;
  isEnabled: boolean;
  assignedVehicleIds: readonly string[];
}

export interface GeofenceGeoJsonProperties {
  id: string;
  name: string;
  zoneType: string;
  shapeType: string;
  isEnabled: boolean;
  radiusMeters: number | null;
  assignedCount: number;
}

export interface MapRoutePointInput {
  latitude: number;
  longitude: number;
  speedKmh: number;
  recordedAt: string;
  isSimulated: boolean;
}

export interface RouteEndpointGeoJsonProperties {
  role: 'START' | 'END';
  recordedAt: string;
  speedKmh: number;
  isSimulated: boolean;
}

export const DEFAULT_OSM_TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';

export const MAP_PROVIDER_TERMS: Record<MapProviderType, MapProviderTerms> = {
  maplibre_osm: {
    provider: 'maplibre_osm',
    displayName: 'MapLibre + OpenStreetMap',
    attribution: '© OpenStreetMap contributors',
    usageRestrictions:
      'Subject to OpenStreetMap Foundation Tile Usage Policy: preserve "© OpenStreetMap contributors" attribution and avoid bulk tile scraping; use self-hosted/commercial vector tiles for high-volume production traffic.',
  },
  mapbox: {
    provider: 'mapbox',
    displayName: 'Mapbox Styles',
    attribution: '© Mapbox © OpenStreetMap contributors',
    usageRestrictions:
      'Requires a commercial Mapbox account, public client style URL, and Mapbox ToS compliance; never bundle secret sk.* tokens in browser code.',
  },
  google_maps: {
    provider: 'google_maps',
    displayName: 'Google Maps Platform',
    attribution: '© Google',
    usageRestrictions:
      'Requires licensed Google Maps Tiles API credentials and official Google attribution via dedicated Maps SDK or Maps Tiles session proxy.',
  },
};

export function getMapProviderCapabilities(provider: MapProviderType): MapProviderCapabilities {
  switch (provider) {
    case 'google_maps':
      return {
        provider,
        supportsVectorTiles: true,
        supportsLiveTrafficOverlay: true,
        supportsDirectionsApi: true,
      };
    case 'mapbox':
      return {
        provider,
        supportsVectorTiles: true,
        supportsLiveTrafficOverlay: true,
        supportsDirectionsApi: true,
      };
    case 'maplibre_osm':
    default:
      return {
        provider: 'maplibre_osm',
        supportsVectorTiles: true,
        supportsLiveTrafficOverlay: false,
        supportsDirectionsApi: false,
      };
  }
}

export function isSafePublicMapUrl(url: string | undefined): url is string {
  if (!url) return false;
  const trimmed = url.trim();
  if (!/^https?:\/\/[^\s]+$/i.test(trimmed)) return false;
  // Never allow secret tokens in browser-exposed map style/tile URLs.
  if (/(^|[?&#=/])(sk\.|secret=|private_key=)/i.test(trimmed)) {
    return false;
  }
  return true;
}

export function buildOsmRasterStyle(tileUrl?: string): MapLibreStyleSpec {
  const safeTileUrl = isSafePublicMapUrl(tileUrl) ? tileUrl.trim() : DEFAULT_OSM_TILE_URL;
  return {
    version: 8,
    name: 'FleetOS OpenStreetMap Standard',
    sources: {
      osm_raster: {
        type: 'raster',
        tiles: [safeTileUrl],
        tileSize: 256,
        attribution: MAP_PROVIDER_TERMS.maplibre_osm.attribution,
        maxzoom: 19,
      },
    },
    layers: [
      {
        id: 'osm-raster-base',
        type: 'raster',
        source: 'osm_raster',
        minzoom: 0,
        maxzoom: 19,
      },
    ],
  };
}

export function resolveMapStyleConfig(options?: {
  provider?: string | null;
  styleUrl?: string | null;
  tileUrl?: string | null;
}): ResolvedMapStyleConfig {
  const rawProvider = (options?.provider ?? 'maplibre_osm').trim().toLowerCase();
  const provider: MapProviderType =
    rawProvider === 'mapbox' || rawProvider === 'google_maps' ? rawProvider : 'maplibre_osm';
  const capabilities = getMapProviderCapabilities(provider);
  const terms = MAP_PROVIDER_TERMS[provider];

  const candidateStyleUrl = options?.styleUrl?.trim();
  const candidateTileUrl = options?.tileUrl?.trim();

  if (candidateStyleUrl && !isSafePublicMapUrl(candidateStyleUrl)) {
    return {
      provider: 'maplibre_osm',
      capabilities: getMapProviderCapabilities('maplibre_osm'),
      style: buildOsmRasterStyle(),
      attribution: MAP_PROVIDER_TERMS.maplibre_osm.attribution,
      termsSummary: MAP_PROVIDER_TERMS.maplibre_osm.usageRestrictions,
      warning: 'Configured map style URL is invalid or contains restricted token patterns; fell back to OpenStreetMap raster tiles.',
    };
  }

  if (provider === 'maplibre_osm') {
    const style = isSafePublicMapUrl(candidateStyleUrl)
      ? candidateStyleUrl
      : buildOsmRasterStyle(candidateTileUrl);
    return {
      provider,
      capabilities,
      style,
      attribution: terms.attribution,
      termsSummary: terms.usageRestrictions,
      warning: null,
    };
  }

  if (isSafePublicMapUrl(candidateStyleUrl)) {
    return {
      provider,
      capabilities,
      style: candidateStyleUrl,
      attribution: terms.attribution,
      termsSummary: terms.usageRestrictions,
      warning: null,
    };
  }

  return {
    provider,
    capabilities,
    style: buildOsmRasterStyle(candidateTileUrl),
    attribution: `${terms.attribution} | Fallback: ${MAP_PROVIDER_TERMS.maplibre_osm.attribution}`,
    termsSummary: terms.usageRestrictions,
    warning: `Provider "${provider}" requires a valid NEXT_PUBLIC_MAP_STYLE_URL; using MapLibre OpenStreetMap raster fallback.`,
  };
}

export function isValidWgs84Coordinate(lat: number, lng: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
  if (Math.abs(lat) < 1e-6 && Math.abs(lng) < 1e-6) return false;
  return true;
}

export function vehiclesToGeoJsonFeatureCollection(
  vehicles: readonly MapVehicleInput[],
): GeoJsonFeatureCollection<GeoJsonPointGeometry, VehicleGeoJsonProperties> {
  const features: Array<GeoJsonFeature<GeoJsonPointGeometry, VehicleGeoJsonProperties>> = [];

  for (const v of vehicles) {
    if (!v.telemetry) continue;
    const { latitude, longitude, speedKmh, recordedAt } = v.telemetry;
    if (!isValidWgs84Coordinate(latitude, longitude)) continue;

    features.push({
      type: 'Feature',
      id: v.vehicleId,
      geometry: {
        type: 'Point',
        // GeoJSON & MapLibre strictly require [longitude, latitude].
        coordinates: [longitude, latitude],
      },
      properties: {
        vehicleId: v.vehicleId,
        registrationNumber: v.registrationNumber,
        vehicleName: v.vehicleName,
        vehicleType: v.vehicleType ?? '',
        assignedDriverName: v.assignedDriverName ?? '',
        activeTripSummary: v.activeTrip
          ? `${v.activeTrip.origin} → ${v.activeTrip.destination} (${v.activeTrip.status})`
          : '',
        connectionStatus: v.connectionStatus,
        speedKmh: Number.isFinite(speedKmh) ? speedKmh : 0,
        recordedAt,
        latitude,
        longitude,
        isSimulated: v.isSimulated,
        dataSource: v.dataSource ?? 'UNKNOWN',
      },
    });
  }

  return { type: 'FeatureCollection', features };
}

export function circleGeofenceToPolygonRing(
  centerLat: number,
  centerLng: number,
  radiusMeters: number,
  steps = 64,
): [number, number][] {
  if (!Number.isFinite(centerLat) || !Number.isFinite(centerLng) || !Number.isFinite(radiusMeters) || radiusMeters <= 0) {
    return [];
  }

  const earthRadiusMeters = 6_371_000;
  const latRad = (centerLat * Math.PI) / 180;
  const lngRad = (centerLng * Math.PI) / 180;
  const angularDistance = radiusMeters / earthRadiusMeters;
  const ring: [number, number][] = [];

  for (let i = 0; i <= steps; i++) {
    const bearing = (2 * Math.PI * i) / steps;
    const pLat = Math.asin(
      Math.sin(latRad) * Math.cos(angularDistance) +
        Math.cos(latRad) * Math.sin(angularDistance) * Math.cos(bearing),
    );
    const pLng =
      lngRad +
      Math.atan2(
        Math.sin(bearing) * Math.sin(angularDistance) * Math.cos(latRad),
        Math.cos(angularDistance) - Math.sin(latRad) * Math.sin(pLat),
      );
    const degLat = Math.max(-89.9, Math.min(89.9, (pLat * 180) / Math.PI));
    const degLng = ((((pLng * 180) / Math.PI) + 540) % 360) - 180;
    ring.push([degLng, degLat]);
  }

  return ring;
}

export function geofencesToGeoJsonFeatureCollection(
  geofences: readonly MapGeofenceInput[],
): GeoJsonFeatureCollection<GeoJsonPolygonGeometry, GeofenceGeoJsonProperties> {
  const features: Array<GeoJsonFeature<GeoJsonPolygonGeometry, GeofenceGeoJsonProperties>> = [];

  for (const gf of geofences) {
    let ring: [number, number][] = [];

    if (
      gf.shapeType === 'CIRCLE' &&
      gf.centerLat !== null &&
      gf.centerLng !== null &&
      gf.radiusMeters !== null
    ) {
      ring = circleGeofenceToPolygonRing(gf.centerLat, gf.centerLng, gf.radiusMeters);
    } else if (gf.polygonPoints && gf.polygonPoints.length >= 3) {
      ring = gf.polygonPoints
        .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
        .map((p) => [p.lng, p.lat] as [number, number]);
      if (ring.length >= 3) {
        const first = ring[0]!;
        const last = ring[ring.length - 1]!;
        if (first[0] !== last[0] || first[1] !== last[1]) {
          ring.push([first[0], first[1]]);
        }
      }
    }

    if (ring.length < 4) continue;

    features.push({
      type: 'Feature',
      id: gf.id,
      geometry: {
        type: 'Polygon',
        coordinates: [ring],
      },
      properties: {
        id: gf.id,
        name: gf.name,
        zoneType: gf.zoneType,
        shapeType: gf.shapeType,
        isEnabled: gf.isEnabled,
        radiusMeters: gf.radiusMeters,
        assignedCount: gf.assignedVehicleIds.length,
      },
    });
  }

  return { type: 'FeatureCollection', features };
}

export function telemetryHistoryToRouteGeoJson(points: readonly MapRoutePointInput[]): {
  lineFeatureCollection: GeoJsonFeatureCollection<GeoJsonLineStringGeometry, { containsSimulated: boolean; pointCount: number }>;
  endpointFeatureCollection: GeoJsonFeatureCollection<GeoJsonPointGeometry, RouteEndpointGeoJsonProperties>;
  orderedPoints: MapRoutePointInput[];
  containsSimulated: boolean;
} {
  const validOrdered = [...points]
    .filter((p) => isValidWgs84Coordinate(p.latitude, p.longitude) && !Number.isNaN(new Date(p.recordedAt).getTime()))
    .sort((a, b) => new Date(a.recordedAt).getTime() - new Date(b.recordedAt).getTime());

  const containsSimulated = validOrdered.some((p) => p.isSimulated);

  if (validOrdered.length === 0) {
    return {
      lineFeatureCollection: { type: 'FeatureCollection', features: [] },
      endpointFeatureCollection: { type: 'FeatureCollection', features: [] },
      orderedPoints: [],
      containsSimulated: false,
    };
  }

  const start = validOrdered[0]!;
  const end = validOrdered[validOrdered.length - 1]!;
  const endpoints: Array<GeoJsonFeature<GeoJsonPointGeometry, RouteEndpointGeoJsonProperties>> = [
    {
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [start.longitude, start.latitude] },
      properties: {
        role: 'START',
        recordedAt: start.recordedAt,
        speedKmh: start.speedKmh,
        isSimulated: start.isSimulated,
      },
    },
  ];

  if (validOrdered.length > 1) {
    endpoints.push({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [end.longitude, end.latitude] },
      properties: {
        role: 'END',
        recordedAt: end.recordedAt,
        speedKmh: end.speedKmh,
        isSimulated: end.isSimulated,
      },
    });
  }

  const lineFeatures: Array<
    GeoJsonFeature<GeoJsonLineStringGeometry, { containsSimulated: boolean; pointCount: number }>
  > =
    validOrdered.length >= 2
      ? [
          {
            type: 'Feature',
            geometry: {
              type: 'LineString',
              coordinates: validOrdered.map((p) => [p.longitude, p.latitude]),
            },
            properties: {
              containsSimulated,
              pointCount: validOrdered.length,
            },
          },
        ]
      : [];

  return {
    lineFeatureCollection: { type: 'FeatureCollection', features: lineFeatures },
    endpointFeatureCollection: { type: 'FeatureCollection', features: endpoints },
    orderedPoints: validOrdered,
    containsSimulated,
  };
}

export function computeBoundsForPositions(
  coords: readonly LatLng[],
): [[number, number], [number, number]] | null {
  const valid = coords.filter((c) => isValidWgs84Coordinate(c.lat, c.lng));
  if (valid.length === 0) return null;

  let minLat = valid[0]!.lat;
  let maxLat = valid[0]!.lat;
  let minLng = valid[0]!.lng;
  let maxLng = valid[0]!.lng;

  for (const c of valid) {
    if (c.lat < minLat) minLat = c.lat;
    if (c.lat > maxLat) maxLat = c.lat;
    if (c.lng < minLng) minLng = c.lng;
    if (c.lng > maxLng) maxLng = c.lng;
  }

  return [
    [minLng, minLat],
    [maxLng, maxLat],
  ];
}
