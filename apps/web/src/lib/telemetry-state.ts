import type { ViewportBounds } from '@fleetos/map-core';
import type { LiveVehicleTrackingView, NormalizedTelemetry } from '@fleetos/shared-types';

export const VIEWPORT_REFRESH_DEBOUNCE_MS = 350;

export type TelemetryReconcileAction =
  | 'updated_existing'
  | 'updated_in_viewport'
  | 'removed_left_viewport'
  | 'entered_viewport_needs_fetch'
  | 'needs_metadata_refresh'
  | 'ignored_outside_viewport'
  | 'ignored_stale'
  | 'ignored_duplicate'
  | 'ignored_cross_tenant'
  | 'ignored_invalid';

export interface TelemetryReconcileOptions {
  viewportMode?: boolean;
  viewportBounds?: ViewportBounds | null;
  latestTimestamps?: Map<string, number>;
  expectedOrganizationId?: string | null;
}

export interface TelemetryReconcileResult {
  vehicles: LiveVehicleTrackingView[];
  action: TelemetryReconcileAction;
  needsRefresh: boolean;
  vehicleId: string;
  acceptedTimestampMs?: number | null;
}

export function isValidViewportBounds(
  bounds: ViewportBounds | null | undefined,
): bounds is ViewportBounds {
  if (!bounds) return false;
  return (
    Number.isFinite(bounds.west) &&
    Number.isFinite(bounds.south) &&
    Number.isFinite(bounds.east) &&
    Number.isFinite(bounds.north) &&
    bounds.west < bounds.east &&
    bounds.south < bounds.north &&
    bounds.south >= -90 &&
    bounds.north <= 90 &&
    bounds.west >= -180 &&
    bounds.east <= 180
  );
}

export function isCoordinateWithinViewport(
  lat: number,
  lng: number,
  bounds: ViewportBounds,
): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !isValidViewportBounds(bounds)) {
    return false;
  }
  return (
    lat >= bounds.south &&
    lat <= bounds.north &&
    lng >= bounds.west &&
    lng <= bounds.east
  );
}

/**
 * Reconciles an incoming WebSocket telemetry event against current live vehicles,
 * handling out-of-order rejection, incremental marker updates, viewport boundary exits,
 * and signaling when a viewport entry requires fetching full tenant-scoped vehicle metadata.
 * Never fabricates missing vehicle, driver, or trip attributes.
 */
export function reconcileRealtimeTelemetryUpdate(
  prev: LiveVehicleTrackingView[],
  update: NormalizedTelemetry,
  options: TelemetryReconcileOptions = {},
): TelemetryReconcileResult {
  if (
    typeof update.organizationId === 'string' &&
    update.organizationId.length > 0 &&
    typeof options.expectedOrganizationId === 'string' &&
    options.expectedOrganizationId.length > 0 &&
    update.organizationId !== options.expectedOrganizationId
  ) {
    return {
      vehicles: prev,
      action: 'ignored_cross_tenant',
      needsRefresh: false,
      vehicleId: update.vehicleId,
      acceptedTimestampMs: null,
    };
  }

  const incomingTs = Date.parse(update.recordedAt);
  if (
    Number.isNaN(incomingTs) ||
    !Number.isFinite(update.latitude) ||
    !Number.isFinite(update.longitude) ||
    update.latitude < -90 ||
    update.latitude > 90 ||
    update.longitude < -180 ||
    update.longitude > 180
  ) {
    return {
      vehicles: prev,
      action: 'ignored_invalid',
      needsRefresh: false,
      vehicleId: update.vehicleId,
      acceptedTimestampMs: null,
    };
  }

  const existing = prev.find((item) => item.vehicleId === update.vehicleId) ?? null;
  const existingItemTs = existing?.telemetry ? Date.parse(existing.telemetry.recordedAt) : NaN;
  const recordedHighWater = options.latestTimestamps?.get(update.vehicleId) ?? -Infinity;
  const maxKnownTs = Math.max(
    recordedHighWater,
    Number.isNaN(existingItemTs) ? -Infinity : existingItemTs,
  );

  if (incomingTs < maxKnownTs) {
    return {
      vehicles: prev,
      action: 'ignored_stale',
      needsRefresh: false,
      vehicleId: update.vehicleId,
      acceptedTimestampMs: null,
    };
  }

  if (existing?.telemetry && isSameTelemetrySample(existing.telemetry, update)) {
    return {
      vehicles: prev,
      action: 'ignored_duplicate',
      needsRefresh: false,
      vehicleId: update.vehicleId,
      acceptedTimestampMs: null,
    };
  }

  options.latestTimestamps?.set(update.vehicleId, incomingTs);

  const activeViewport =
    options.viewportMode === true && isValidViewportBounds(options.viewportBounds)
      ? options.viewportBounds
      : null;

  if (activeViewport) {
    const inside = isCoordinateWithinViewport(update.latitude, update.longitude, activeViewport);

    if (!inside) {
      if (existing) {
        return {
          vehicles: prev.filter((item) => item.vehicleId !== update.vehicleId),
          action: 'removed_left_viewport',
          needsRefresh: false,
          vehicleId: update.vehicleId,
          acceptedTimestampMs: incomingTs,
        };
      }
      return {
        vehicles: prev,
        action: 'ignored_outside_viewport',
        needsRefresh: false,
        vehicleId: update.vehicleId,
        acceptedTimestampMs: incomingTs,
      };
    }

    if (!existing) {
      return {
        vehicles: prev,
        action: 'entered_viewport_needs_fetch',
        needsRefresh: true,
        vehicleId: update.vehicleId,
        acceptedTimestampMs: incomingTs,
      };
    }

    return {
      vehicles: prev.map((item) =>
        item.vehicleId === update.vehicleId ? mergeTelemetryFields(item, update) : item,
      ),
      action: 'updated_in_viewport',
      needsRefresh: false,
      vehicleId: update.vehicleId,
      acceptedTimestampMs: incomingTs,
    };
  }

  // Non-viewport mode: update existing vehicles incrementally or request metadata refresh if unknown.
  if (!existing) {
    return {
      vehicles: prev,
      action: 'needs_metadata_refresh',
      needsRefresh: true,
      vehicleId: update.vehicleId,
      acceptedTimestampMs: incomingTs,
    };
  }

  return {
    vehicles: prev.map((item) =>
      item.vehicleId === update.vehicleId ? mergeTelemetryFields(item, update) : item,
    ),
    action: 'updated_existing',
    needsRefresh: false,
    vehicleId: update.vehicleId,
    acceptedTimestampMs: incomingTs,
  };
}

/**
 * Preserved convenience wrapper for non-viewport telemetry merging.
 */
export function applyRealtimeTelemetryUpdate(
  prev: LiveVehicleTrackingView[],
  update: NormalizedTelemetry,
): LiveVehicleTrackingView[] {
  return reconcileRealtimeTelemetryUpdate(prev, update, { viewportMode: false }).vehicles;
}

/**
 * Merges a newly fetched backend snapshot against newer in-memory WebSocket updates so
 * slow HTTP responses never overwrite fresher telemetry or re-add vehicles that already left the viewport.
 */
export function mergeSnapshotWithCachedRealtime(
  fetched: LiveVehicleTrackingView[],
  cachedRealtimeByVehicle: ReadonlyMap<string, NormalizedTelemetry>,
  options: {
    viewportMode?: boolean;
    viewportBounds?: ViewportBounds | null;
    latestTimestamps?: Map<string, number>;
  } = {},
): LiveVehicleTrackingView[] {
  const activeViewport =
    options.viewportMode === true && isValidViewportBounds(options.viewportBounds)
      ? options.viewportBounds
      : null;

  const merged: LiveVehicleTrackingView[] = [];

  for (const item of fetched) {
    const fetchedTs = item.telemetry ? Date.parse(item.telemetry.recordedAt) : -Infinity;
    if (!Number.isNaN(fetchedTs) && options.latestTimestamps) {
      const prevTs = options.latestTimestamps.get(item.vehicleId) ?? -Infinity;
      if (fetchedTs > prevTs) {
        options.latestTimestamps.set(item.vehicleId, fetchedTs);
      }
    }

    const cachedWs = cachedRealtimeByVehicle.get(item.vehicleId);
    const cachedTs = cachedWs ? Date.parse(cachedWs.recordedAt) : -Infinity;

    if (cachedWs && !Number.isNaN(cachedTs) && cachedTs > fetchedTs) {
      if (activeViewport && !isCoordinateWithinViewport(cachedWs.latitude, cachedWs.longitude, activeViewport)) {
        continue;
      }
      merged.push(mergeTelemetryFields(item, cachedWs));
      continue;
    }

    merged.push(item);
  }

  return merged;
}

function mergeTelemetryFields(
  item: LiveVehicleTrackingView,
  update: NormalizedTelemetry,
): LiveVehicleTrackingView {
  return {
    ...item,
    telemetry: update,
    lastUpdatedAt: update.recordedAt,
    connectionStatus: update.connectionStatus,
    isSimulated: update.isSimulated,
    dataSource: update.dataSource,
  };
}

function isSameTelemetrySample(a: NormalizedTelemetry, b: NormalizedTelemetry): boolean {
  return (
    a.recordedAt === b.recordedAt &&
    a.latitude === b.latitude &&
    a.longitude === b.longitude &&
    a.speedKmh === b.speedKmh &&
    a.heading === b.heading &&
    a.ignitionOn === b.ignitionOn &&
    a.odometerKm === b.odometerKm &&
    a.connectionStatus === b.connectionStatus &&
    a.isSimulated === b.isSimulated &&
    a.dataSource === b.dataSource
  );
}
