import type { ViewportBounds } from '@fleetos/map-core';
import type { LiveVehicleTrackingView, NormalizedTelemetry } from '@fleetos/shared-types';

export const VIEWPORT_REFRESH_DEBOUNCE_MS = 350;
export const MAX_CACHED_TELEMETRY_ENTRIES = 500;
export const MAX_HIGH_WATER_TIMESTAMP_ENTRIES = 2000;

const ORG_ID_FORMAT_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates that an organization identifier is a non-empty string with safe identifier characters.
 */
export function isValidOrganizationId(value: unknown): value is string {
  return typeof value === 'string' && ORG_ID_FORMAT_REGEX.test(value);
}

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
  | 'ignored_invalid_organization'
  | 'ignored_invalid';

export interface TelemetryReconcileOptions {
  viewportMode?: boolean;
  viewportBounds?: ViewportBounds | null;
  latestTimestamps?: Map<string, number>;
  recordTimestamp?: (vehicleId: string, timestampMs: number) => void;
  expectedOrganizationId?: string | null;
}

export interface SnapshotRequestToken {
  organizationEpoch: number;
  exitRevision: number;
}

export interface SnapshotMergeOutcome {
  vehicles: LiveVehicleTrackingView[];
  supersededByExit: boolean;
  staleOrganizationEpoch: boolean;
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
  evictionCount: number;
  exitRevision: number;
  organizationEpoch: number;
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
  const safeVehicleId =
    update && typeof update === 'object' && typeof (update as { vehicleId?: unknown }).vehicleId === 'string'
      ? update.vehicleId
      : '';

  if (!update || typeof update !== 'object') {
    return {
      vehicles: prev,
      action:
        options.expectedOrganizationId !== undefined
          ? 'ignored_invalid_organization'
          : 'ignored_invalid',
      needsRefresh: false,
      vehicleId: '',
      acceptedTimestampMs: null,
    };
  }

  const incomingOrgRaw = (update as { organizationId?: unknown }).organizationId;
  const hasExpectedOrgOption = options.expectedOrganizationId !== undefined;

  if (hasExpectedOrgOption) {
    const expectedOrg = options.expectedOrganizationId;
    if (!isValidOrganizationId(expectedOrg) || !isValidOrganizationId(incomingOrgRaw)) {
      return {
        vehicles: prev,
        action: 'ignored_invalid_organization',
        needsRefresh: false,
        vehicleId: safeVehicleId,
        acceptedTimestampMs: null,
      };
    }

    if (UUID_REGEX.test(expectedOrg) && !UUID_REGEX.test(incomingOrgRaw)) {
      return {
        vehicles: prev,
        action: 'ignored_invalid_organization',
        needsRefresh: false,
        vehicleId: safeVehicleId,
        acceptedTimestampMs: null,
      };
    }

    if (incomingOrgRaw !== expectedOrg) {
      return {
        vehicles: prev,
        action: 'ignored_cross_tenant',
        needsRefresh: false,
        vehicleId: safeVehicleId,
        acceptedTimestampMs: null,
      };
    }
  } else if (incomingOrgRaw !== undefined && !isValidOrganizationId(incomingOrgRaw)) {
    return {
      vehicles: prev,
      action: 'ignored_invalid_organization',
      needsRefresh: false,
      vehicleId: safeVehicleId,
      acceptedTimestampMs: null,
    };
  }

  const recordTimestamp = (vehicleId: string, ts: number): void => {
    if (options.recordTimestamp) {
      options.recordTimestamp(vehicleId, ts);
    } else {
      touchMapLru(options.latestTimestamps, vehicleId, ts);
    }
  };

  const incomingTs = Date.parse(update.recordedAt);
  if (
    safeVehicleId.trim().length === 0 ||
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
      vehicleId: safeVehicleId,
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

  const activeViewport =
    options.viewportMode === true && isValidViewportBounds(options.viewportBounds)
      ? options.viewportBounds
      : null;

  if (activeViewport) {
    const inside = isCoordinateWithinViewport(update.latitude, update.longitude, activeViewport);

    if (!inside) {
      if (existing) {
        recordTimestamp(update.vehicleId, incomingTs);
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
        recordTimestamp(update.vehicleId, incomingTs);
      }
      return {
        vehicles: prev,
        action: 'ignored_outside_viewport',
        needsRefresh: false,
        vehicleId: update.vehicleId,
        acceptedTimestampMs: null,
      };
    }

    recordTimestamp(update.vehicleId, incomingTs);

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
  recordTimestamp(update.vehicleId, incomingTs);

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
 * Bounded, tenant-resettable cache & ordering tracker (C-19 / C-20):
 * - Validates organization ID strictly before mutating telemetry caches or state.
 * - Drops unknown outside-viewport packets without allocating cache or timestamp entries.
 * - Enforces unconditional hard LRU upper bounds on cached telemetry (`<= 500`) and
 *   per-vehicle high-water timestamps (`<= 2,000`) with zero auxiliary Set/Map retention.
 * - Eliminates global timestamp floors (so Vehicle A's timestamp never rejects unrelated
 *   Vehicle B), instead tracking O(1) scalar `exitRevision` + `organizationEpoch` tokens
 *   so stale in-flight HTTP snapshots started before an exit never resurrect exited vehicles
 *   even after both caches have evicted that vehicle.
 */
export class TelemetryRetentionStore {
  private readonly maxCachedEntries: number;
  private readonly maxTimestampEntries: number;
  private readonly latestTimestamps = new Map<string, number>();
  private readonly cachedRealtime = new Map<string, NormalizedTelemetry>();
  private activeCount = 0;
  private evictionCount = 0;
  private exitRevision = 0;
  private organizationEpoch = 0;

  constructor(options?: { maxCachedEntries?: number; maxTimestampEntries?: number }) {
    this.maxCachedEntries = Math.max(
      1,
      Math.floor(options?.maxCachedEntries ?? MAX_CACHED_TELEMETRY_ENTRIES),
    );
    this.maxTimestampEntries = Math.max(
      1,
      Math.floor(options?.maxTimestampEntries ?? MAX_HIGH_WATER_TIMESTAMP_ENTRIES),
    );
  }

  beginSnapshotRequest(): SnapshotRequestToken {
    return {
      organizationEpoch: this.organizationEpoch,
      exitRevision: this.exitRevision,
    };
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
      recordTimestamp: (vehicleId, ts) => this.recordTimestamp(vehicleId, ts),
      expectedOrganizationId: options.expectedOrganizationId,
    });

    if (
      result.action === 'ignored_cross_tenant' ||
      result.action === 'ignored_invalid_organization' ||
      result.action === 'ignored_invalid'
    ) {
      return result;
    }

    this.activeCount = result.vehicles.length;

    if (result.action === 'removed_left_viewport') {
      this.exitRevision += 1;
    }

    const shouldCachePayload =
      result.action === 'updated_existing' ||
      result.action === 'updated_in_viewport' ||
      result.action === 'removed_left_viewport' ||
      result.action === 'entered_viewport_needs_fetch' ||
      result.action === 'needs_metadata_refresh';

    if (shouldCachePayload) {
      this.recordCachedTelemetry(update.vehicleId, update);
    }

    this.enforceLimits();
    return result;
  }

  mergeSnapshotWithMeta(
    fetched: LiveVehicleTrackingView[],
    options: {
      viewportMode?: boolean;
      viewportBounds?: ViewportBounds | null;
      currentVehicles?: readonly LiveVehicleTrackingView[];
      snapshotToken?: SnapshotRequestToken;
    } = {},
  ): SnapshotMergeOutcome {
    if (
      options.snapshotToken &&
      options.snapshotToken.organizationEpoch !== this.organizationEpoch
    ) {
      return {
        vehicles: [...(options.currentVehicles ?? [])],
        supersededByExit: false,
        staleOrganizationEpoch: true,
      };
    }

    const supersededByExit =
      options.snapshotToken !== undefined &&
      options.snapshotToken.exitRevision < this.exitRevision;

    const merged = mergeSnapshotWithCachedRealtime(fetched, this.cachedRealtime, {
      viewportMode: options.viewportMode,
      viewportBounds: options.viewportBounds,
      currentVehicles: options.currentVehicles,
      knownLatestTimestamps: this.latestTimestamps,
      excludeUnconfirmedAdditions: supersededByExit,
    });

    const mergedIds = new Set<string>();
    for (const v of merged) {
      mergedIds.add(v.vehicleId);
    }
    this.activeCount = merged.length;

    const fetchedTsByVehicle = new Map<string, number>();
    for (const item of fetched) {
      const ts = item.telemetry ? Date.parse(item.telemetry.recordedAt) : NaN;
      fetchedTsByVehicle.set(item.vehicleId, Number.isNaN(ts) ? -Infinity : ts);
    }

    // Prune settled WS deltas where Postgres snapshot already matches/supersedes cached telemetry,
    // plus exited/absent vehicles cleared by authoritative post-exit snapshots.
    for (const [vehicleId, cached] of [...this.cachedRealtime.entries()]) {
      const fetchedTs = fetchedTsByVehicle.get(vehicleId);
      const cachedTs = Date.parse(cached.recordedAt);
      if (!mergedIds.has(vehicleId) && (fetchedTs !== undefined || !supersededByExit)) {
        this.cachedRealtime.delete(vehicleId);
      } else if (
        fetchedTs !== undefined &&
        !Number.isNaN(cachedTs) &&
        fetchedTs >= cachedTs
      ) {
        this.cachedRealtime.delete(vehicleId);
      } else if (mergedIds.has(vehicleId)) {
        touchMapLru(this.cachedRealtime, vehicleId, cached);
      }
    }

    // Ingest snapshot timestamps in chronological ascending order so any overflow evicts
    // the oldest entries deterministically under the configured LRU bound.
    const timestampUpdates: Array<{ vehicleId: string; ts: number }> = [];
    for (const v of merged) {
      const ts = v.telemetry ? Date.parse(v.telemetry.recordedAt) : NaN;
      if (!Number.isNaN(ts)) {
        timestampUpdates.push({ vehicleId: v.vehicleId, ts });
      }
    }
    timestampUpdates.sort((a, b) => a.ts - b.ts);

    for (const entry of timestampUpdates) {
      this.recordTimestamp(entry.vehicleId, entry.ts);
    }

    this.enforceLimits();
    return {
      vehicles: merged,
      supersededByExit,
      staleOrganizationEpoch: false,
    };
  }

  mergeSnapshot(
    fetched: LiveVehicleTrackingView[],
    options: {
      viewportMode?: boolean;
      viewportBounds?: ViewportBounds | null;
      currentVehicles?: readonly LiveVehicleTrackingView[];
      snapshotToken?: SnapshotRequestToken;
    } = {},
  ): LiveVehicleTrackingView[] {
    return this.mergeSnapshotWithMeta(fetched, options).vehicles;
  }

  clear(): void {
    this.latestTimestamps.clear();
    this.cachedRealtime.clear();
    this.activeCount = 0;
    this.evictionCount = 0;
    this.exitRevision = 0;
    this.organizationEpoch += 1;
  }

  getLimits(): { maxCachedEntries: number; maxTimestampEntries: number } {
    return {
      maxCachedEntries: this.maxCachedEntries,
      maxTimestampEntries: this.maxTimestampEntries,
    };
  }

  getStats(): TelemetryRetentionStats {
    return {
      cachedCount: this.cachedRealtime.size,
      timestampCount: this.latestTimestamps.size,
      activeCount: this.activeCount,
      evictionCount: this.evictionCount,
      exitRevision: this.exitRevision,
      organizationEpoch: this.organizationEpoch,
    };
  }

  hasCachedVehicle(vehicleId: string): boolean {
    return this.cachedRealtime.has(vehicleId);
  }

  hasTimestampFor(vehicleId: string): boolean {
    return this.latestTimestamps.has(vehicleId);
  }

  private recordCachedTelemetry(vehicleId: string, update: NormalizedTelemetry): void {
    if (!this.cachedRealtime.has(vehicleId) && this.cachedRealtime.size >= this.maxCachedEntries) {
      this.evictOneCacheEntry();
    }
    touchMapLru(this.cachedRealtime, vehicleId, update);
  }

  private recordTimestamp(vehicleId: string, ts: number): void {
    if (Number.isNaN(ts)) return;
    const existing = this.latestTimestamps.get(vehicleId);
    if (existing === undefined && this.latestTimestamps.size >= this.maxTimestampEntries) {
      this.evictOneTimestampEntry();
    }
    const nextTs = existing !== undefined ? Math.max(existing, ts) : ts;
    touchMapLru(this.latestTimestamps, vehicleId, nextTs);
  }

  private evictOneCacheEntry(): boolean {
    const oldestKey = this.cachedRealtime.keys().next().value;
    if (oldestKey !== undefined) {
      this.cachedRealtime.delete(oldestKey);
      this.evictionCount += 1;
      return true;
    }
    return false;
  }

  private evictOneTimestampEntry(): boolean {
    const oldestKey = this.latestTimestamps.keys().next().value;
    if (oldestKey !== undefined) {
      this.latestTimestamps.delete(oldestKey);
      this.evictionCount += 1;
      return true;
    }
    return false;
  }

  private enforceLimits(): void {
    while (this.cachedRealtime.size > this.maxCachedEntries) {
      if (!this.evictOneCacheEntry()) break;
    }
    while (this.latestTimestamps.size > this.maxTimestampEntries) {
      if (!this.evictOneTimestampEntry()) break;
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
    knownLatestTimestamps?: ReadonlyMap<string, number>;
    currentVehicles?: readonly LiveVehicleTrackingView[];
    excludeUnconfirmedAdditions?: boolean;
  } = {},
): LiveVehicleTrackingView[] {
  const activeViewport =
    options.viewportMode === true && isValidViewportBounds(options.viewportBounds)
      ? options.viewportBounds
      : null;

  const currentById = new Map<string, LiveVehicleTrackingView>();
  for (const current of options.currentVehicles ?? []) {
    currentById.set(current.vehicleId, current);
  }

  const merged: LiveVehicleTrackingView[] = [];

  for (const item of fetched) {
    const fetchedTs = item.telemetry ? Date.parse(item.telemetry.recordedAt) : -Infinity;
    const knownHighWater = options.knownLatestTimestamps?.get(item.vehicleId) ?? -Infinity;

    if (!Number.isNaN(fetchedTs) && options.latestTimestamps) {
      const prevTs = options.latestTimestamps.get(item.vehicleId) ?? -Infinity;
      if (fetchedTs > prevTs) {
        touchMapLru(options.latestTimestamps, item.vehicleId, fetchedTs);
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

    const current = currentById.get(item.vehicleId);
    const currentTelemetry = current?.telemetry ?? null;
    const currentTs = currentTelemetry ? Date.parse(currentTelemetry.recordedAt) : -Infinity;
    if (currentTelemetry && !Number.isNaN(currentTs) && currentTs > fetchedTs) {
      if (
        activeViewport &&
        !isCoordinateWithinViewport(currentTelemetry.latitude, currentTelemetry.longitude, activeViewport)
      ) {
        continue;
      }
      merged.push(mergeTelemetryFields(item, currentTelemetry));
      continue;
    }

    // If an exited vehicle had its outside-viewport cached payload evicted (>500 cap) while
    // latestTimestamps still records a newer per-vehicle timestamp (> fetchedTs) and the vehicle
    // is absent from currentVehicles, do not re-introduce it from a slower in-flight snapshot.
    if (activeViewport && !cachedWs && !currentTelemetry && knownHighWater > fetchedTs) {
      continue;
    }

    // If this HTTP snapshot was started before a viewport exit occurred (request-generation check)
    // and the vehicle is neither currently tracked nor confirmed re-entering via cached WS data,
    // do not resurrect it from the pre-exit snapshot even if both caches evicted its entry.
    if (
      activeViewport &&
      options.excludeUnconfirmedAdditions === true &&
      !cachedWs &&
      !currentById.has(item.vehicleId)
    ) {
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
