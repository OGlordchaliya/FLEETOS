import { DeviceConnectionStatus, type TelemetrySensorValue } from '@fleetos/shared-types';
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
const MAX_TELEMETRY_SENSOR_KEYS = 32;

export function validateTelemetryReading(
  reading: RawTelemetryReading,
  now = new Date(),
): TelemetryValidationResult {
  if (!reading.deviceIdentifier || reading.deviceIdentifier.trim().length === 0) {
    return { valid: false, reason: 'Missing deviceIdentifier' };
  }
  if (reading.deviceIdentifier.trim().length > 120) {
    return { valid: false, reason: 'deviceIdentifier exceeds maximum length of 120 characters' };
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

  if (
    reading.fuelLevelPct !== undefined &&
    reading.fuelLevelPct !== null &&
    (!Number.isFinite(reading.fuelLevelPct) || reading.fuelLevelPct < 0 || reading.fuelLevelPct > 100)
  ) {
    return { valid: false, reason: 'Invalid fuelLevelPct (expected 0..100)' };
  }

  if (
    reading.heading !== undefined &&
    reading.heading !== null &&
    (!Number.isFinite(reading.heading) || reading.heading < 0 || reading.heading > 360)
  ) {
    return { valid: false, reason: 'Invalid heading (expected 0..360)' };
  }

  if (
    reading.odometerKm !== undefined &&
    reading.odometerKm !== null &&
    (!Number.isFinite(reading.odometerKm) || reading.odometerKm < 0)
  ) {
    return { valid: false, reason: 'Invalid odometerKm (expected non-negative value)' };
  }

  if (
    reading.accuracyMeters !== undefined &&
    reading.accuracyMeters !== null &&
    (!Number.isFinite(reading.accuracyMeters) || reading.accuracyMeters < 0)
  ) {
    return { valid: false, reason: 'Invalid accuracyMeters (expected non-negative value)' };
  }

  if (reading.sensors !== undefined && reading.sensors !== null) {
    if (typeof reading.sensors !== 'object' || Array.isArray(reading.sensors)) {
      return { valid: false, reason: 'Sensors metadata must be a key-value map' };
    }
    const entries = Object.entries(reading.sensors);
    if (entries.length > MAX_TELEMETRY_SENSOR_KEYS) {
      return { valid: false, reason: 'Too many sensor metadata keys' };
    }
    for (const [key, value] of entries) {
      if (!key || key.length > 64) {
        return { valid: false, reason: 'Invalid sensor key length' };
      }
      const isValidVal =
        value === null ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)) ||
        (typeof value === 'string' && value.length <= 256);
      if (!isValidVal) {
        return { valid: false, reason: `Invalid sensor value for "${key}"` };
      }
    }
  }

  const recordedAtDate = new Date(reading.recordedAt);
  if (Number.isNaN(recordedAtDate.getTime())) {
    return { valid: false, reason: 'Invalid recordedAt timestamp' };
  }

  if (recordedAtDate.getUTCFullYear() < 2000) {
    return {
      valid: false,
      reason: 'Telemetry timestamp precedes minimum operational year (2000)',
    };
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

export function normalizeSensorsRecord(
  raw: unknown,
): Record<string, TelemetrySensorValue> | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const clean: Record<string, TelemetrySensorValue> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (
      value === null ||
      typeof value === 'boolean' ||
      typeof value === 'string' ||
      (typeof value === 'number' && Number.isFinite(value))
    ) {
      clean[key] = value;
    }
  }
  return Object.keys(clean).length > 0 ? clean : null;
}
