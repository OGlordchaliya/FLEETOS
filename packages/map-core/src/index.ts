/**
 * Provider-independent map abstraction layer.
 * Map providers render geographic tiles and overlays; they do NOT provide live GPS telemetry.
 */

export type MapProviderType = 'maplibre_osm' | 'mapbox' | 'google_maps';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface MapProviderCapabilities {
  provider: MapProviderType;
  supportsVectorTiles: boolean;
  supportsLiveTrafficOverlay: boolean;
  supportsDirectionsApi: boolean;
}

export interface MapAdapterConfig {
  provider: MapProviderType;
  apiKey?: string;
  styleUrl?: string;
}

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
