import { DeviceConnectionStatus } from '@fleetos/shared-types';
import type { RawTelemetryReading } from './adapters/gps-provider-adapter.interface';

export interface TelemetryValidationResult {
  valid: boolean;
  reason?: string;
  recordedAtDate?: Date;
}

const STALE_THRESHOLD_MS = 5 * 60 * 1000;
const OFFLINE_THRESHOLD_MS = 30 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000;
const MAX_PLAUSIBLE_SPEED_KMH = 300;

export function validateTelemetryReading(
  reading: RawTelemetryReading,
  now = new Date(),
): TelemetryValidationResult {
  if (!reading.deviceIdentifier || reading.deviceIdentifier.trim().length === 0) {
    return { valid: false, reason: 'Missing deviceIdentifier' };
  }

  if (
    !Number.isFinite(reading.latitude) ||
    !Number.isFinite(reading.longitude) ||
    reading.latitude < -90 ||
    reading.latitude > 90 ||
    reading.longitude < -180 ||
    reading.longitude > 180
  ) {
    return { valid: false, reason: 'GPS coordinates out of WGS84 range' };
  }

  // Reject (0, 0) null-island coordinates commonly emitted by uninitialized receivers.
  if (Math.abs(reading.latitude) < 1e-6 && Math.abs(reading.longitude) < 1e-6) {
    return { valid: false, reason: 'Invalid null-island (0,0) coordinates' };
  }

  const speed = reading.speedKmh ?? 0;
  if (!Number.isFinite(speed) || speed < 0 || speed > MAX_PLAUSIBLE_SPEED_KMH) {
    return { valid: false, reason: 'Implausible or negative speed value' };
  }

  const recordedAtDate = new Date(reading.recordedAt);
  if (Number.isNaN(recordedAtDate.getTime())) {
    return { valid: false, reason: 'Invalid recordedAt timestamp' };
  }

  if (recordedAtDate.getTime() > now.getTime() + MAX_FUTURE_SKEW_MS) {
    return { valid: false, reason: 'Telemetry timestamp is too far in the future' };
  }

  return { valid: true, recordedAtDate };
}

export function computeDeviceConnectionStatus(
  lastTelemetryAt: Date | null,
  now = new Date(),
): DeviceConnectionStatus {
  if (!lastTelemetryAt) return DeviceConnectionStatus.UNCONFIGURED;
  const ageMs = now.getTime() - lastTelemetryAt.getTime();
  if (ageMs <= STALE_THRESHOLD_MS) return DeviceConnectionStatus.ONLINE;
  if (ageMs <= OFFLINE_THRESHOLD_MS) return DeviceConnectionStatus.STALE;
  return DeviceConnectionStatus.OFFLINE;
}
