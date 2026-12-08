import type { ViewportBounds } from '@fleetos/map-core';
import type { LiveVehicleTrackingView, NormalizedTelemetry } from '@fleetos/shared-types';

export const VIEWPORT_REFRESH_DEBOUNCE_MS = 350;
export const MAX_CACHED_TELEMETRY_ENTRIES = 500;
export const MAX_HIGH_WATER_TIMESTAMP_ENTRIES = 2000;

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
  retiredTimestampFloorMs?: number;
}

export interface TelemetryReconcileResult {
  vehicles: LiveVehicleTrackingView[];
  action: TelemetryReconcileAction;
  needsRefresh: boolean;
  vehicleId: string;
  acceptedTimestampMs?: number | null;
}

export interface TelemetryRetentionStats {
  cachedCount: number;
  timestampCount: number;
  activeCount: number;
  retiredFloorMs: number;
  evictionCount: number;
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
  const retiredFloorMs = !existing ? (options.retiredTimestampFloorMs ?? -Infinity) : -Infinity;
  const maxKnownTs = Math.max(
    recordedHighWater,
    retiredFloorMs,
    Number.isNaN(existingItemTs) ? -Infinity : existingItemTs,
  );

  if (incomingTs < maxKnownTs || (!existing && incomingTs === retiredFloorMs && retiredFloorMs > -Infinity)) {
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

  const activeViewport =
    options.viewportMode === true && isValidViewportBounds(options.viewportBounds)
      ? options.viewportBounds
      : null;

  if (activeViewport) {
    const inside = isCoordinateWithinViewport(update.latitude, update.longitude, activeViewport);

    if (!inside) {
      if (existing) {
        touchMapLru(options.latestTimestamps, update.vehicleId, incomingTs);
        return {
          vehicles: prev.filter((item) => item.vehicleId !== update.vehicleId),
          action: 'removed_left_viewport',
          needsRefresh: false,
          vehicleId: update.vehicleId,
          acceptedTimestampMs: incomingTs,
        };
      }
      // Known exited vehicle continuing outside bounds advances its high-water mark;
      // unknown outside-viewport vehicles are NOT retained (C-19 bounded cache).
      if (options.latestTimestamps?.has(update.vehicleId)) {
        touchMapLru(options.latestTimestamps, update.vehicleId, incomingTs);
      }
      return {
        vehicles: prev,
        action: 'ignored_outside_viewport',
        needsRefresh: false,
        vehicleId: update.vehicleId,
        acceptedTimestampMs: null,
      };
    }

    touchMapLru(options.latestTimestamps, update.vehicleId, incomingTs);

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
  touchMapLru(options.latestTimestamps, update.vehicleId, incomingTs);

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
 * Bounded, tenant-resettable cache & ordering tracker (C-19):
 * - Drops unknown outside-viewport packets without allocating cache/timestamp entries.
 * - Preserves ordering timestamps for known vehicles that leave the viewport.
 * - Pins currently visible vehicles against eviction while LRU-evicting inactive entries above capacity
 *   and advancing a monotonic retired watermark floor so delayed events never resurrect evicted state.
 */
export class TelemetryRetentionStore {
  private readonly maxCachedEntries: number;
  private readonly maxTimestampEntries: number;
  private readonly latestTimestamps = new Map<string, number>();
  private readonly cachedRealtime = new Map<string, NormalizedTelemetry>();
  private activeVehicleIds = new Set<string>();
  private retiredFloorMs = -Infinity;
  private evictionCount = 0;

  constructor(options?: { maxCachedEntries?: number; maxTimestampEntries?: number }) {
    this.maxCachedEntries = Math.max(1, options?.maxCachedEntries ?? MAX_CACHED_TELEMETRY_ENTRIES);
    this.maxTimestampEntries = Math.max(
      this.maxCachedEntries,
      options?.maxTimestampEntries ?? MAX_HIGH_WATER_TIMESTAMP_ENTRIES,
    );
  }

  reconcile(
    prev: LiveVehicleTrackingView[],
    update: NormalizedTelemetry,
    options: {
      viewportMode?: boolean;
      viewportBounds?: ViewportBounds | null;
      expectedOrganizationId?: string | null;
    } = {},
  ): TelemetryReconcileResult {
    const result = reconcileRealtimeTelemetryUpdate(prev, update, {
      viewportMode: options.viewportMode,
      viewportBounds: options.viewportBounds,
      latestTimestamps: this.latestTimestamps,
      expectedOrganizationId: options.expectedOrganizationId,
      retiredTimestampFloorMs: this.retiredFloorMs,
    });

    this.activeVehicleIds = new Set(result.vehicles.map((v) => v.vehicleId));

    const shouldCachePayload =
      result.action === 'updated_existing' ||
      result.action === 'updated_in_viewport' ||
      result.action === 'removed_left_viewport' ||
      result.action === 'entered_viewport_needs_fetch' ||
      result.action === 'needs_metadata_refresh';

    if (shouldCachePayload) {
      touchMapLru(this.cachedRealtime, update.vehicleId, update);
    }

    this.evictInactiveOverCapacity();
    return result;
  }

  mergeSnapshot(
    fetched: LiveVehicleTrackingView[],
    options: {
      viewportMode?: boolean;
      viewportBounds?: ViewportBounds | null;
    } = {},
  ): LiveVehicleTrackingView[] {
    const merged = mergeSnapshotWithCachedRealtime(fetched, this.cachedRealtime, {
      viewportMode: options.viewportMode,
      viewportBounds: options.viewportBounds,
      latestTimestamps: this.latestTimestamps,
    });

    this.activeVehicleIds = new Set(merged.map((v) => v.vehicleId));

    const fetchedIds = new Set(fetched.map((v) => v.vehicleId));
    for (const [vehicleId, cached] of [...this.cachedRealtime.entries()]) {
      if (!this.activeVehicleIds.has(vehicleId) && fetchedIds.has(vehicleId)) {
        // Exited vehicle already filtered out of merged view; drop redundant payload while keeping timestamp guard.
        this.cachedRealtime.delete(vehicleId);
      } else if (this.activeVehicleIds.has(vehicleId)) {
        touchMapLru(this.cachedRealtime, vehicleId, cached);
      }
    }

    for (const v of merged) {
      const ts = v.telemetry ? Date.parse(v.telemetry.recordedAt) : NaN;
      if (!Number.isNaN(ts)) {
        const existingTs = this.latestTimestamps.get(v.vehicleId) ?? -Infinity;
        touchMapLru(this.latestTimestamps, v.vehicleId, Math.max(existingTs, ts));
      }
    }

    this.evictInactiveOverCapacity();
    return merged;
  }

  clear(): void {
    this.latestTimestamps.clear();
    this.cachedRealtime.clear();
    this.activeVehicleIds.clear();
    this.retiredFloorMs = -Infinity;
    this.evictionCount = 0;
  }

  getStats(): TelemetryRetentionStats {
    return {
      cachedCount: this.cachedRealtime.size,
      timestampCount: this.latestTimestamps.size,
      activeCount: this.activeVehicleIds.size,
      retiredFloorMs: this.retiredFloorMs,
      evictionCount: this.evictionCount,
    };
  }

  hasCachedVehicle(vehicleId: string): boolean {
    return this.cachedRealtime.has(vehicleId);
  }

  hasTimestampFor(vehicleId: string): boolean {
    return this.latestTimestamps.has(vehicleId);
  }

  private evictInactiveOverCapacity(): void {
    if (this.cachedRealtime.size > this.maxCachedEntries) {
      for (const key of this.cachedRealtime.keys()) {
        if (this.cachedRealtime.size <= this.maxCachedEntries) break;
        if (this.activeVehicleIds.has(key)) continue;
        this.cachedRealtime.delete(key);
        this.evictionCount += 1;
      }
    }

    if (this.latestTimestamps.size > this.maxTimestampEntries) {
      for (const [key, ts] of this.latestTimestamps.entries()) {
        if (this.latestTimestamps.size <= this.maxTimestampEntries) break;
        if (this.activeVehicleIds.has(key)) continue;
        this.latestTimestamps.delete(key);
        if (ts > this.retiredFloorMs) {
          this.retiredFloorMs = ts;
        }
        this.evictionCount += 1;
      }
    }
  }
}

export function createTelemetryRetentionStore(options?: {
  maxCachedEntries?: number;
  maxTimestampEntries?: number;
}): TelemetryRetentionStore {
  return new TelemetryRetentionStore(options);
}

function touchMapLru<T>(map: Map<string, T> | undefined, key: string, value: T): void {
  if (!map) return;
  if (map.has(key)) {
    map.delete(key);
  }
  map.set(key, value);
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
