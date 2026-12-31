'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Map as MapLibreMap,
  NavigationControl,
  Popup,
  ScaleControl,
  setWorkerUrl,
  type ExpressionSpecification,
  type GeoJSONSource,
  type MapLayerMouseEvent,
  type StyleSpecification,
} from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  computeBoundsForPositions,
  geofencesToGeoJsonFeatureCollection,
  resolveMapStyleConfig,
  telemetryHistoryToRouteGeoJson,
  vehiclesToGeoJsonFeatureCollection,
  type ViewportBounds,
} from '@fleetos/map-core';
import {
  DeviceConnectionStatus,
  LocationClassification,
  type GeofenceView,
  type LiveVehicleTrackingView,
  type NormalizedTelemetry,
} from '@fleetos/shared-types';
import { AlertTriangle, LocateFixed, Radio, RefreshCw } from 'lucide-react';
import { StatusBadge } from '../ui/DesignSystem';

export type { ViewportBounds };

export interface FleetMapPanelProps {
  vehicles: LiveVehicleTrackingView[];
  geofences?: GeofenceView[];
  selectedVehicleId?: string | null;
  onSelectVehicle?: (vehicleId: string) => void;
  routePoints?: NormalizedTelemetry[];
  playbackPoint?: NormalizedTelemetry | null;
  onBoundsChange?: (bounds: ViewportBounds) => void;
  heightClassName?: string;
}

const DEFAULT_CENTER: [number, number] = [72.8777, 19.076];
const DEFAULT_ZOOM = 10;
const MAPLIBRE_WORKER_PATH = '/maplibre/maplibre-gl-worker.mjs';

function configureMapLibreWorker(): void {
  if (typeof window === 'undefined') return;
  const origin = window.location?.origin;
  const workerUrl =
    origin && origin !== 'null' ? `${origin}${MAPLIBRE_WORKER_PATH}` : MAPLIBRE_WORKER_PATH;
  if (typeof setWorkerUrl === 'function') {
    setWorkerUrl(workerUrl);
  }
}

const SOURCE_VEHICLES = 'fleetos-vehicles';
const SOURCE_GEOFENCES = 'fleetos-geofences';
const SOURCE_ROUTE = 'fleetos-route';
const SOURCE_ROUTE_ENDPOINTS = 'fleetos-route-endpoints';
const SOURCE_PLAYBACK_CURSOR = 'fleetos-playback-cursor';

const LAYER_CLUSTERS = 'fleetos-vehicle-clusters';
const LAYER_CLUSTER_COUNT = 'fleetos-vehicle-cluster-count';
const LAYER_VEHICLE_HALO = 'fleetos-vehicle-selected-halo';
const LAYER_VEHICLES = 'fleetos-vehicle-points';
const LAYER_VEHICLE_LABELS = 'fleetos-vehicle-labels';
const LAYER_GEOFENCES_FILL = 'fleetos-geofences-fill';
const LAYER_GEOFENCES_LINE = 'fleetos-geofences-outline';
const LAYER_GEOFENCES_LABELS = 'fleetos-geofences-labels';
const LAYER_ROUTE_LINE = 'fleetos-route-line';
const LAYER_ROUTE_ENDPOINTS = 'fleetos-route-endpoints';
const LAYER_PLAYBACK_CURSOR = 'fleetos-playback-cursor';

function syncMapDomTelemetry(container: HTMLElement | null, map: MapLibreMap | null): void {
  if (!container || !map) return;
  const loadedSources = [
    SOURCE_VEHICLES,
    SOURCE_GEOFENCES,
    SOURCE_ROUTE,
    SOURCE_ROUTE_ENDPOINTS,
    SOURCE_PLAYBACK_CURSOR,
  ].filter((id) => Boolean(map.getSource(id)));
  const loadedLayers = [
    LAYER_GEOFENCES_FILL,
    LAYER_GEOFENCES_LINE,
    LAYER_GEOFENCES_LABELS,
    LAYER_ROUTE_LINE,
    LAYER_ROUTE_ENDPOINTS,
    LAYER_PLAYBACK_CURSOR,
    LAYER_CLUSTERS,
    LAYER_CLUSTER_COUNT,
    LAYER_VEHICLE_HALO,
    LAYER_VEHICLES,
    LAYER_VEHICLE_LABELS,
  ].filter((id) => typeof map.getLayer === 'function' && Boolean(map.getLayer(id)));

  container.dataset.sourcesLoaded = loadedSources.join(',');
  container.dataset.layersLoaded = loadedLayers.join(',');
  if (typeof map.getCenter === 'function') {
    const center = map.getCenter();
    if (center) {
      container.dataset.mapCenter = `${center.lng.toFixed(5)},${center.lat.toFixed(5)}`;
    }
  }
  if (typeof map.getZoom === 'function') {
    const zoom = map.getZoom();
    if (typeof zoom === 'number' && Number.isFinite(zoom)) {
      container.dataset.mapZoom = zoom.toFixed(2);
    }
  }
}

function appendMetaRow(parent: HTMLElement, label: string, value: string): void {
  const row = document.createElement('div');
  row.className = 'flex justify-between gap-3 text-[11px] leading-tight text-slate-600';
  const k = document.createElement('span');
  k.className = 'font-medium text-slate-500';
  k.textContent = label;
  const v = document.createElement('span');
  v.className = 'text-right font-medium text-slate-900';
  v.textContent = value;
  row.append(k, v);
  parent.appendChild(row);
}

/**
 * Constructs safe DOM popup nodes without string HTML interpolation (prevents XSS from vehicle/driver names).
 */
export function buildVehiclePopupNode(vehicle: LiveVehicleTrackingView): HTMLElement {
  const root = document.createElement('div');
  root.className = 'min-w-[210px] space-y-1.5 font-sans text-slate-900';

  const header = document.createElement('div');
  header.className = 'flex items-center justify-between gap-2 border-b border-slate-200 pb-1';
  const title = document.createElement('strong');
  title.className = 'text-xs font-semibold text-slate-900';
  title.textContent = vehicle.registrationNumber;
  const classification = vehicle.locationClassification ?? vehicle.connectionStatus;
  const statusPill = document.createElement('span');
  statusPill.className =
    'rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ' +
    (classification === LocationClassification.LIVE ||
    classification === DeviceConnectionStatus.ONLINE
      ? 'bg-emerald-100 text-emerald-800'
      : classification === LocationClassification.STALE ||
          classification === LocationClassification.LAST_KNOWN
        ? 'bg-amber-100 text-amber-800'
        : 'bg-rose-100 text-rose-800');
  statusPill.textContent =
    classification === 'LAST_KNOWN' ? 'LAST KNOWN (NOT LIVE)' : String(classification);
  header.append(title, statusPill);
  root.appendChild(header);

  const sub = document.createElement('div');
  sub.className = 'text-[11px] text-slate-600';
  sub.textContent = vehicle.vehicleType
    ? `${vehicle.vehicleName} · ${vehicle.vehicleType}`
    : vehicle.vehicleName;
  root.appendChild(sub);

  if (vehicle.isSimulated) {
    const simBadge = document.createElement('div');
    simBadge.className =
      'inline-block rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900';
    simBadge.textContent = 'SIMULATED TELEMETRY';
    root.appendChild(simBadge);
  }

  const meta = document.createElement('div');
  meta.className = 'space-y-1 pt-1';
  if (vehicle.telemetry) {
    appendMetaRow(
      meta,
      'Coordinates',
      `${vehicle.telemetry.latitude.toFixed(5)}, ${vehicle.telemetry.longitude.toFixed(5)}`,
    );
    appendMetaRow(meta, 'Speed', `${vehicle.telemetry.speedKmh.toFixed(1)} km/h`);
    appendMetaRow(meta, 'Updated', new Date(vehicle.telemetry.recordedAt).toLocaleString());
  }
  if (vehicle.assignedDriverName) {
    appendMetaRow(meta, 'Driver', vehicle.assignedDriverName);
  }
  if (vehicle.activeTrip) {
    appendMetaRow(
      meta,
      'Current Trip',
      `${vehicle.activeTrip.origin} → ${vehicle.activeTrip.destination} (${vehicle.activeTrip.status})`,
    );
  }
  root.appendChild(meta);
  return root;
}

function buildHaloFilter(selectedId: string | null | undefined): ExpressionSpecification {
  return ['==', ['get', 'vehicleId'], selectedId ?? '__none__'] as ExpressionSpecification;
}

function syncSelectedVehicleOverlay(
  map: MapLibreMap,
  vehiclesList: LiveVehicleTrackingView[],
  selectedId: string | null | undefined,
  popupRef: React.MutableRefObject<Popup | null>,
): void {
  if (map.getLayer(LAYER_VEHICLE_HALO)) {
    map.setFilter(LAYER_VEHICLE_HALO, buildHaloFilter(selectedId));
  }

  popupRef.current?.remove();
  popupRef.current = null;

  if (!selectedId) return;
  const selected = vehiclesList.find((v) => v.vehicleId === selectedId);
  if (!selected || !selected.telemetry) return;

  const popup = new Popup({ offset: 14, closeButton: true })
    .setLngLat([selected.telemetry.longitude, selected.telemetry.latitude])
    .setDOMContent(buildVehiclePopupNode(selected))
    .addTo(map);
  popupRef.current = popup;
}

export function FleetMapPanel({
  vehicles,
  geofences = [],
  selectedVehicleId,
  onSelectVehicle,
  routePoints = [],
  playbackPoint = null,
  onBoundsChange,
  heightClassName = 'h-80 sm:h-96',
}: FleetMapPanelProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MapLibreMap | null>(null);
  const popupRef = useRef<Popup | null>(null);
  const mapReadyRef = useRef(false);
  const initialFitDoneRef = useRef(false);

  const onSelectVehicleRef = useRef(onSelectVehicle);
  onSelectVehicleRef.current = onSelectVehicle;
  const onBoundsChangeRef = useRef(onBoundsChange);
  onBoundsChangeRef.current = onBoundsChange;

  const [mapError, setMapError] = useState<string | null>(null);
  const [tileWarning, setTileWarning] = useState<string | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);

  const mapConfig = useMemo(
    () =>
      resolveMapStyleConfig({
        provider: process.env.NEXT_PUBLIC_MAP_PROVIDER,
        styleUrl: process.env.NEXT_PUBLIC_MAP_STYLE_URL,
        tileUrl: process.env.NEXT_PUBLIC_MAP_TILE_URL,
      }),
    [],
  );

  const vehiclesGeoJson = useMemo(() => vehiclesToGeoJsonFeatureCollection(vehicles), [vehicles]);
  const geofencesGeoJson = useMemo(() => geofencesToGeoJsonFeatureCollection(geofences), [geofences]);
  const routeGeoJson = useMemo(() => telemetryHistoryToRouteGeoJson(routePoints), [routePoints]);
  const playbackCursorGeoJson = useMemo(
    () => ({
      type: 'FeatureCollection' as const,
      features: playbackPoint
        ? [
            {
              type: 'Feature' as const,
              geometry: {
                type: 'Point' as const,
                coordinates: [playbackPoint.longitude, playbackPoint.latitude] as [number, number],
              },
              properties: {
                recordedAt: playbackPoint.recordedAt,
                speedKmh: playbackPoint.speedKmh,
                isSimulated: playbackPoint.isSimulated,
              },
            },
          ]
        : [],
    }),
    [playbackPoint],
  );

  const vehiclesGeoJsonRef = useRef(vehiclesGeoJson);
  vehiclesGeoJsonRef.current = vehiclesGeoJson;
  const geofencesGeoJsonRef = useRef(geofencesGeoJson);
  geofencesGeoJsonRef.current = geofencesGeoJson;
  const routeGeoJsonRef = useRef(routeGeoJson);
  routeGeoJsonRef.current = routeGeoJson;
  const playbackCursorRef = useRef(playbackCursorGeoJson);
  playbackCursorRef.current = playbackCursorGeoJson;
  const selectedIdRef = useRef(selectedVehicleId);
  selectedIdRef.current = selectedVehicleId;
  const located = useMemo(() => vehicles.filter((v) => v.telemetry !== null), [vehicles]);
  const locatedRef = useRef(located);
  locatedRef.current = located;
  const containsSimulated =
    located.some((v) => v.isSimulated) || routeGeoJson.containsSimulated;

  // Initialize MapLibre GL JS lifecycle once per style config / retry
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    setMapError(null);
    setTileWarning(mapConfig.warning);
    mapReadyRef.current = false;
    container.dataset.mapLoaded = 'false';
    container.dataset.mapResizeCount = '0';

    let createdMap: MapLibreMap;
    try {
      configureMapLibreWorker();
      createdMap = new MapLibreMap({
        container,
        style: mapConfig.style as string | StyleSpecification,
        center: DEFAULT_CENTER,
        zoom: DEFAULT_ZOOM,
        attributionControl: { compact: true },
      });
    } catch (err) {
      setMapError(
        err instanceof Error
          ? `Map initialization failed: ${err.message}`
          : 'WebGL map initialization failed in this browser environment.',
      );
      return;
    }

    const map = createdMap;
    mapRef.current = map;
    map.addControl(new NavigationControl({ showCompass: true }), 'top-right');
    map.addControl(new ScaleControl({ maxWidth: 120, unit: 'metric' }), 'bottom-left');

    const handleLoad = () => {
      if (!map) return;

      map.addSource(SOURCE_GEOFENCES, {
        type: 'geojson',
        data: geofencesGeoJsonRef.current,
      });
      map.addLayer({
        id: LAYER_GEOFENCES_FILL,
        type: 'fill',
        source: SOURCE_GEOFENCES,
        paint: {
          'fill-color': ['case', ['boolean', ['get', 'isEnabled'], true], '#0ea5e9', '#94a3b8'],
          'fill-opacity': 0.16,
        },
      });
      map.addLayer({
        id: LAYER_GEOFENCES_LINE,
        type: 'line',
        source: SOURCE_GEOFENCES,
        paint: {
          'line-color': ['case', ['boolean', ['get', 'isEnabled'], true], '#0284c7', '#64748b'],
          'line-width': 2,
          'line-dasharray': [3, 2],
        },
      });
      map.addLayer({
        id: LAYER_GEOFENCES_LABELS,
        type: 'symbol',
        source: SOURCE_GEOFENCES,
        layout: {
          'text-field': ['get', 'name'],
          'text-size': 11,
        },
        paint: {
          'text-color': '#0369a1',
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.5,
        },
      });

      map.addSource(SOURCE_ROUTE, {
        type: 'geojson',
        data: routeGeoJsonRef.current.lineFeatureCollection,
      });
      map.addLayer({
        id: LAYER_ROUTE_LINE,
        type: 'line',
        source: SOURCE_ROUTE,
        paint: {
          'line-color': [
            'case',
            ['boolean', ['get', 'containsSimulated'], false],
            '#d97706',
            '#0284c7',
          ],
          'line-width': 4,
          'line-opacity': 0.9,
        },
      });

      map.addSource(SOURCE_ROUTE_ENDPOINTS, {
        type: 'geojson',
        data: routeGeoJsonRef.current.endpointFeatureCollection,
      });
      map.addLayer({
        id: LAYER_ROUTE_ENDPOINTS,
        type: 'circle',
        source: SOURCE_ROUTE_ENDPOINTS,
        paint: {
          'circle-radius': 6,
          'circle-color': ['match', ['get', 'role'], 'START', '#10b981', '#e11d48'],
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
        },
      });

      map.addSource(SOURCE_PLAYBACK_CURSOR, {
        type: 'geojson',
        data: playbackCursorRef.current,
      });
      map.addLayer({
        id: LAYER_PLAYBACK_CURSOR,
        type: 'circle',
        source: SOURCE_PLAYBACK_CURSOR,
        paint: {
          'circle-radius': 9,
          'circle-color': '#f43f5e',
          'circle-stroke-width': 3,
          'circle-stroke-color': '#ffffff',
        },
      });

      map.addSource(SOURCE_VEHICLES, {
        type: 'geojson',
        data: vehiclesGeoJsonRef.current,
        cluster: true,
        clusterMaxZoom: 13,
        clusterRadius: 48,
      });

      map.addLayer({
        id: LAYER_CLUSTERS,
        type: 'circle',
        source: SOURCE_VEHICLES,
        filter: ['has', 'point_count'],
        paint: {
          'circle-color': [
            'step',
            ['get', 'point_count'],
            '#0284c7',
            10,
            '#0369a1',
            50,
            '#1e3a8a',
          ],
          'circle-radius': ['step', ['get', 'point_count'], 17, 10, 22, 50, 27],
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
        },
      });

      map.addLayer({
        id: LAYER_CLUSTER_COUNT,
        type: 'symbol',
        source: SOURCE_VEHICLES,
        filter: ['has', 'point_count'],
        layout: {
          'text-field': ['get', 'point_count_abbreviated'],
          'text-size': 12,
        },
        paint: {
          'text-color': '#ffffff',
        },
      });

      map.addLayer({
        id: LAYER_VEHICLE_HALO,
        type: 'circle',
        source: SOURCE_VEHICLES,
        filter: buildHaloFilter(selectedIdRef.current),
        paint: {
          'circle-radius': 15,
          'circle-color': 'rgba(56, 189, 248, 0.35)',
          'circle-stroke-width': 2,
          'circle-stroke-color': '#0284c7',
        },
      });

      map.addLayer({
        id: LAYER_VEHICLES,
        type: 'circle',
        source: SOURCE_VEHICLES,
        filter: ['!', ['has', 'point_count']],
        paint: {
          'circle-radius': 7,
          'circle-color': [
            'case',
            ['all', ['==', ['get', 'connectionStatus'], DeviceConnectionStatus.ONLINE], ['boolean', ['get', 'isSimulated'], false]],
            '#f59e0b',
            ['==', ['get', 'connectionStatus'], DeviceConnectionStatus.ONLINE],
            '#10b981',
            ['==', ['get', 'connectionStatus'], DeviceConnectionStatus.STALE],
            '#fb923c',
            '#ef4444',
          ],
          'circle-stroke-width': 2,
          'circle-stroke-color': '#ffffff',
        },
      });

      map.addLayer({
        id: LAYER_VEHICLE_LABELS,
        type: 'symbol',
        source: SOURCE_VEHICLES,
        filter: ['!', ['has', 'point_count']],
        layout: {
          'text-field': ['get', 'registrationNumber'],
          'text-size': 11,
          'text-offset': [0, 1.3],
          'text-anchor': 'top',
        },
        paint: {
          'text-color': '#0f172a',
          'text-halo-color': '#ffffff',
          'text-halo-width': 1.5,
        },
      });

      map.on('click', LAYER_CLUSTERS, (e: MapLayerMouseEvent) => {
        const feature = e.features?.[0];
        if (!feature || feature.geometry.type !== 'Point') return;
        const clusterId = feature.properties?.['cluster_id'] as number | undefined;
        if (typeof clusterId !== 'number') return;
        const source = map?.getSource(SOURCE_VEHICLES) as GeoJSONSource | undefined;
        if (!source) return;
        const coords = feature.geometry.coordinates as [number, number];
        void source.getClusterExpansionZoom(clusterId).then((zoom) => {
          map?.easeTo({ center: coords, zoom });
        });
      });

      map.on('click', LAYER_VEHICLES, (e: MapLayerMouseEvent) => {
        const feature = e.features?.[0];
        const vehicleId = feature?.properties?.['vehicleId'];
        if (typeof vehicleId === 'string' && vehicleId.length > 0) {
          onSelectVehicleRef.current?.(vehicleId);
        }
      });

      const setPointerCursor = () => {
        if (map) map.getCanvas().style.cursor = 'pointer';
      };
      const resetCursor = () => {
        if (map) map.getCanvas().style.cursor = '';
      };
      map.on('mouseenter', LAYER_CLUSTERS, setPointerCursor);
      map.on('mouseleave', LAYER_CLUSTERS, resetCursor);
      map.on('mouseenter', LAYER_VEHICLES, setPointerCursor);
      map.on('mouseleave', LAYER_VEHICLES, resetCursor);

      mapReadyRef.current = true;
      container.dataset.mapLoaded = 'true';
      syncMapDomTelemetry(container, map);
      syncSelectedVehicleOverlay(map, locatedRef.current, selectedIdRef.current, popupRef);

      if (!initialFitDoneRef.current && locatedRef.current.length > 0) {
        const bounds = computeBoundsForPositions(
          locatedRef.current.map((v) => ({
            lat: v.telemetry!.latitude,
            lng: v.telemetry!.longitude,
          })),
        );
        if (bounds) {
          map.fitBounds(bounds, { padding: 56, maxZoom: 14, duration: 500 });
          initialFitDoneRef.current = true;
        }
      }
    };

    const handleMoveEnd = () => {
      syncMapDomTelemetry(container, map);
      if (!map || !onBoundsChangeRef.current) return;
      const b = map.getBounds();
      onBoundsChangeRef.current({
        west: b.getWest(),
        south: b.getSouth(),
        east: b.getEast(),
        north: b.getNorth(),
      });
    };

    const handleError = (event: { error?: { message?: string } }) => {
      const msg = event?.error?.message ?? 'Map tile or style resource failed to load.';
      setTileWarning(msg);
    };

    map.on('load', handleLoad);
    map.on('moveend', handleMoveEnd);
    map.on('error', handleError);

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        map.resize();
        const prevCount = Number(container.dataset.mapResizeCount ?? '0');
        container.dataset.mapResizeCount = String((Number.isFinite(prevCount) ? prevCount : 0) + 1);
      });
      resizeObserver.observe(container);
    }

    return () => {
      resizeObserver?.disconnect();
      popupRef.current?.remove();
      popupRef.current = null;
      mapReadyRef.current = false;
      container.dataset.mapLoaded = 'false';
      container.dataset.sourcesLoaded = '';
      container.dataset.layersLoaded = '';
      map.off('load', handleLoad);
      map.off('moveend', handleMoveEnd);
      map.off('error', handleError);
      map.remove();
      mapRef.current = null;
    };
  }, [mapConfig, retryNonce]);

  // Update vehicle GeoJSON source incrementally without recreating MapLibre instance
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;

    const source = map.getSource(SOURCE_VEHICLES) as GeoJSONSource | undefined;
    source?.setData(vehiclesGeoJson);

    if (!initialFitDoneRef.current && located.length > 0) {
      const bounds = computeBoundsForPositions(
        located.map((v) => ({
          lat: v.telemetry!.latitude,
          lng: v.telemetry!.longitude,
        })),
      );
      if (bounds) {
        map.fitBounds(bounds, { padding: 56, maxZoom: 14, duration: 500 });
        initialFitDoneRef.current = true;
      }
    }
  }, [located, vehiclesGeoJson]);

  // Update geofences GeoJSON source
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;
    const source = map.getSource(SOURCE_GEOFENCES) as GeoJSONSource | undefined;
    source?.setData(geofencesGeoJson);
  }, [geofencesGeoJson]);

  // Update route history polyline & start/end markers
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;
    const lineSource = map.getSource(SOURCE_ROUTE) as GeoJSONSource | undefined;
    const endSource = map.getSource(SOURCE_ROUTE_ENDPOINTS) as GeoJSONSource | undefined;
    lineSource?.setData(routeGeoJson.lineFeatureCollection);
    endSource?.setData(routeGeoJson.endpointFeatureCollection);

    if (routeGeoJson.orderedPoints.length >= 2) {
      const bounds = computeBoundsForPositions(
        routeGeoJson.orderedPoints.map((p) => ({ lat: p.latitude, lng: p.longitude })),
      );
      if (bounds) {
        map.fitBounds(bounds, { padding: 60, maxZoom: 15, duration: 500 });
      }
    }
  }, [routeGeoJson]);

  // Update active route playback cursor without re-creating sources
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;
    const cursorSource = map.getSource(SOURCE_PLAYBACK_CURSOR) as GeoJSONSource | undefined;
    cursorSource?.setData(playbackCursorGeoJson);
  }, [playbackCursorGeoJson]);

  // Sync selected vehicle halo & interactive MapLibre Popup
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReadyRef.current) return;
    syncSelectedVehicleOverlay(map, vehicles, selectedVehicleId, popupRef);
  }, [selectedVehicleId, vehicles]);

  const handleFitFleet = () => {
    const map = mapRef.current;
    if (!map) return;
    const coords: Array<{ lat: number; lng: number }> = located.map((v) => ({
      lat: v.telemetry!.latitude,
      lng: v.telemetry!.longitude,
    }));
    for (const gf of geofences) {
      if (gf.centerLat !== null && gf.centerLng !== null) {
        coords.push({ lat: gf.centerLat, lng: gf.centerLng });
      } else if (gf.polygonPoints) {
        coords.push(...gf.polygonPoints);
      }
    }
    const bounds = computeBoundsForPositions(coords);
    if (bounds) {
      map.fitBounds(bounds, { padding: 56, maxZoom: 14, duration: 500 });
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-slate-700">
          <Radio className="h-4 w-4 text-sky-600" />
          <span>MapLibre GL · {mapConfig.provider}</span>
          <span className="text-slate-400">|</span>
          <span className="font-normal text-slate-500">
            Located vehicles: {located.length} / {vehicles.length}
          </span>
          {geofences.length > 0 ? (
            <>
              <span className="text-slate-400">|</span>
              <span className="font-normal text-slate-500">Zones: {geofences.length}</span>
            </>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {containsSimulated ? (
            <StatusBadge label="SIMULATED TELEMETRY PRESENT" tone="warning" />
          ) : null}
          <button
            type="button"
            onClick={handleFitFleet}
            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-100"
          >
            <LocateFixed className="h-3.5 w-3.5" />
            Fit Fleet
          </button>
        </div>
      </div>

      {tileWarning ? (
        <div className="flex items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{tileWarning}</span>
        </div>
      ) : null}

      <div className={`relative w-full bg-slate-100 ${heightClassName}`}>
        <div
          ref={containerRef}
          data-testid="fleet-map-container"
          data-vehicle-count={String(located.length)}
          data-geofence-count={String(geofences.length)}
          data-route-point-count={String(routeGeoJson.orderedPoints.length)}
          className="h-full w-full"
          aria-label="Interactive fleet telemetry map"
        />

        {mapError ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-900/90 p-6 text-center text-white">
            <AlertTriangle className="h-8 w-8 text-amber-400" />
            <p className="mt-2 text-sm font-semibold">{mapError}</p>
            <p className="mt-1 max-w-md text-xs text-slate-300">
              MapLibre GL requires WebGL support and network access to the configured tile server ({mapConfig.attribution}).
            </p>
            <button
              type="button"
              onClick={() => setRetryNonce((n) => n + 1)}
              className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-700"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Map Init
            </button>
          </div>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 bg-slate-50 px-4 py-1.5 text-[11px] text-slate-500">
        <span>{mapConfig.attribution}</span>
        <span>
          Legend: <strong className="text-emerald-700">Live</strong> ·{' '}
          <strong className="text-amber-700">Simulated</strong> ·{' '}
          <strong className="text-orange-600">Stale</strong> ·{' '}
          <strong className="text-rose-700">Offline</strong>
        </span>
      </div>
    </div>
  );
}
