export interface GpsDeviceFreshnessCandidate {
  id: string;
  deviceIdentifier?: string;
  lastTelemetryAt: Date | null;
  updatedAt?: Date | null;
}

/**
 * Deterministic comparator selecting the GPS device with the newest telemetry timestamp first,
 * with explicit NULLS LAST semantics and stable tie-breaking (`updatedAt DESC`, `id DESC`).
 */
export function compareGpsDevicesByFreshness(
  a: GpsDeviceFreshnessCandidate,
  b: GpsDeviceFreshnessCandidate,
): number {
  const aTs = a.lastTelemetryAt ? a.lastTelemetryAt.getTime() : Number.NEGATIVE_INFINITY;
  const bTs = b.lastTelemetryAt ? b.lastTelemetryAt.getTime() : Number.NEGATIVE_INFINITY;
  if (aTs !== bTs) {
    return bTs - aTs;
  }

  const aUpd = a.updatedAt ? a.updatedAt.getTime() : Number.NEGATIVE_INFINITY;
  const bUpd = b.updatedAt ? b.updatedAt.getTime() : Number.NEGATIVE_INFINITY;
  if (aUpd !== bUpd) {
    return bUpd - aUpd;
  }

  return b.id.localeCompare(a.id);
}

export function sortGpsDevicesByFreshness<T extends GpsDeviceFreshnessCandidate>(
  devices: readonly T[],
): T[] {
  return [...devices].sort(compareGpsDevicesByFreshness);
}

export function selectPrimaryVehicleGpsDevice<T extends GpsDeviceFreshnessCandidate>(
  devices: readonly T[],
): T | null {
  if (devices.length === 0) return null;
  return sortGpsDevicesByFreshness(devices)[0] ?? null;
}

/**
 * Picks the freshest valid telemetry timestamp across active VehicleLocation and currently
 * paired GPS devices (never letting an older device overwrite a newer fix).
 */
export function resolveVehicleLatestTimestamp(
  locationRecordedAt: Date | null | undefined,
  devices: readonly GpsDeviceFreshnessCandidate[],
): Date | null {
  const primary = selectPrimaryVehicleGpsDevice(devices);
  const deviceTs = primary?.lastTelemetryAt ?? null;
  if (!locationRecordedAt) return deviceTs;
  if (!deviceTs) return locationRecordedAt;
  return deviceTs.getTime() > locationRecordedAt.getTime() ? deviceTs : locationRecordedAt;
}
