import { BadRequestException } from '@nestjs/common';
import { DeviceConnectionStatus, TelemetryDataSource } from '@fleetos/shared-types';
import { describe, expect, it } from 'vitest';
import {
  GenericWebhookGpsAdapter,
  GpsAdapterRegistry,
  SimulatorGpsAdapter,
  ThirdPartyWebhookGpsAdapter,
} from '../../src/gps/adapters/gps-provider-adapter.interface';
import {
  computeDeviceConnectionStatus,
  validateTelemetryReading,
} from '../../src/gps/telemetry-validator';

describe('GPS Adapters & Telemetry Validation', () => {
  it('SimulatorGpsAdapter always marks readings as SIMULATOR and isSimulated=true', () => {
    const adapter = new SimulatorGpsAdapter();
    const readings = adapter.normalizePayload({
      deviceIdentifier: 'SIM-01',
      latitude: 19.076,
      longitude: 72.8777,
      speedKmh: 45,
    });

    expect(readings).toHaveLength(1);
    expect(readings[0]?.isSimulated).toBe(true);
    expect(readings[0]?.dataSource).toBe(TelemetryDataSource.SIMULATOR);
  });

  it('GenericWebhookGpsAdapter validates webhookSecret and normalizes batch payloads', () => {
    const adapter = new GenericWebhookGpsAdapter();
    expect(() => adapter.validateCredentials({ webhookSecret: 'short' })).toThrow(BadRequestException);
    expect(() =>
      adapter.validateCredentials({ webhookSecret: 'super-secret-webhook-key-2026' }),
    ).not.toThrow();

    const readings = adapter.normalizePayload([
      { deviceId: 'HW-101', lat: 28.6139, lng: 77.209, speed: 62, timestamp: '2026-12-05T10:00:00Z' },
    ]);
    expect(readings[0]?.deviceIdentifier).toBe('HW-101');
    expect(readings[0]?.isSimulated).toBe(false);
    expect(readings[0]?.dataSource).toBe(TelemetryDataSource.WEBHOOK);
  });

  it('ThirdPartyWebhookGpsAdapter exposes credential schema, rejects simulator payloads, and normalizes trimmed secret', () => {
    const adapter = new ThirdPartyWebhookGpsAdapter();
    expect(adapter.credentialFields.map((f) => f.key)).toEqual(['webhookSecret']);
    expect(() => adapter.validateCredentials({ mode: 'dev_simulator' })).toThrow(BadRequestException);
    expect(() => adapter.validateCredentials({ webhookSecret: 'short' })).toThrow(BadRequestException);
    expect(adapter.normalizeCredentials({ webhookSecret: '  valid-vendor-secret-key-99  ' })).toEqual({
      webhookSecret: 'valid-vendor-secret-key-99',
    });
  });

  it('GpsAdapterRegistry rejects unknown providers', () => {
    const registry = new GpsAdapterRegistry();
    expect(() => registry.get('UNKNOWN_VENDOR')).toThrow(BadRequestException);
  });

  it('validateTelemetryReading rejects null-island, out-of-range coordinates, implausible speed, and future skew', () => {
    const now = new Date('2026-12-05T10:00:00Z');

    expect(
      validateTelemetryReading(
        {
          deviceIdentifier: 'D1',
          latitude: 0,
          longitude: 0,
          recordedAt: '2026-12-05T09:59:00Z',
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
        },
        now,
      ).valid,
    ).toBe(false);

    expect(
      validateTelemetryReading(
        {
          deviceIdentifier: 'D1',
          latitude: 95,
          longitude: 72,
          recordedAt: '2026-12-05T09:59:00Z',
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
        },
        now,
      ).valid,
    ).toBe(false);

    expect(
      validateTelemetryReading(
        {
          deviceIdentifier: 'D1',
          latitude: 19.076,
          longitude: 72.877,
          speedKmh: 450,
          recordedAt: '2026-12-05T09:59:00Z',
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
        },
        now,
      ).valid,
    ).toBe(false);

    expect(
      validateTelemetryReading(
        {
          deviceIdentifier: 'D1',
          latitude: 19.076,
          longitude: 72.877,
          speedKmh: 50,
          recordedAt: '2026-12-05T10:15:00Z',
          dataSource: TelemetryDataSource.WEBHOOK,
          isSimulated: false,
        },
        now,
      ).valid,
    ).toBe(false);
  });

  it('computeDeviceConnectionStatus accurately identifies ONLINE, STALE, OFFLINE, and UNCONFIGURED', () => {
    const now = new Date('2026-12-05T10:00:00Z');
    expect(computeDeviceConnectionStatus(null, now)).toBe(DeviceConnectionStatus.UNCONFIGURED);
    expect(computeDeviceConnectionStatus(new Date('2026-12-05T09:58:00Z'), now)).toBe(
      DeviceConnectionStatus.ONLINE,
    );
    expect(computeDeviceConnectionStatus(new Date('2026-12-05T09:45:00Z'), now)).toBe(
      DeviceConnectionStatus.STALE,
    );
    expect(computeDeviceConnectionStatus(new Date('2026-12-05T09:00:00Z'), now)).toBe(
      DeviceConnectionStatus.OFFLINE,
    );
  });

  it('rejects out-of-range heading, negative odometer/accuracy, >120-char deviceIdentifier, and pre-2000 epoch timestamps', () => {
    const now = new Date('2026-12-05T10:00:00Z');
    const base = {
      deviceIdentifier: 'DEV-EDGE-01',
      latitude: 19.076,
      longitude: 72.8777,
      speedKmh: 45,
      recordedAt: '2026-12-05T09:59:00Z',
      dataSource: TelemetryDataSource.WEBHOOK,
      isSimulated: false,
    };

    expect(validateTelemetryReading({ ...base, deviceIdentifier: 'X'.repeat(121) }, now).valid).toBe(false);
    expect(validateTelemetryReading({ ...base, heading: -1 }, now).valid).toBe(false);
    expect(validateTelemetryReading({ ...base, heading: 361 }, now).valid).toBe(false);
    expect(validateTelemetryReading({ ...base, heading: 360 }, now).valid).toBe(true);
    expect(validateTelemetryReading({ ...base, odometerKm: -0.5 }, now).valid).toBe(false);
    expect(validateTelemetryReading({ ...base, accuracyMeters: -2 }, now).valid).toBe(false);
    expect(
      validateTelemetryReading({ ...base, recordedAt: '1970-01-01T00:00:00.000Z' }, now).valid,
    ).toBe(false);
  });
});
