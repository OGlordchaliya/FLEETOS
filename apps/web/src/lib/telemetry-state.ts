import type { LiveVehicleTrackingView, NormalizedTelemetry } from '@fleetos/shared-types';

/**
 * Merges an incoming live WebSocket telemetry update into the vehicle snapshot list while
 * rejecting stale or out-of-order coordinates whose recordedAt predates the latest known reading.
 */
export function applyRealtimeTelemetryUpdate(
  prev: LiveVehicleTrackingView[],
  update: NormalizedTelemetry,
): LiveVehicleTrackingView[] {
  const incomingTs = new Date(update.recordedAt).getTime();
  if (Number.isNaN(incomingTs)) return prev;

  return prev.map((item) => {
    if (item.vehicleId !== update.vehicleId) return item;
    if (item.telemetry) {
      const existingTs = new Date(item.telemetry.recordedAt).getTime();
      if (!Number.isNaN(existingTs) && incomingTs < existingTs) {
        return item;
      }
    }

    return {
      ...item,
      telemetry: update,
      lastUpdatedAt: update.recordedAt,
      connectionStatus: update.connectionStatus,
      isSimulated: update.isSimulated,
      dataSource: update.dataSource,
    };
  });
}
