import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it } from 'vitest';
import { createDefaultProtocolAdapterRegistry } from '../../src/gps/adapters/default-registries';
import {
  authorizeProtocolDevice,
  BoundedPacketDeduplicator,
  CanonicalJsonProtocolAdapter,
  ProtocolAdapterRegistry,
  type RegisteredProtocolDevice,
} from '../../src/gps/adapters/protocol-ingestion.interface';

describe('Modular GPS Protocol Adapters & Hardware Onboarding Contracts (D-04/D-05/D-06)', () => {
  const orgA = '11111111-1111-4111-8111-111111111111';
  const orgB = '22222222-2222-4222-8222-222222222222';
  const now = new Date('2026-12-15T12:00:00.000Z');
  const adapter = new CanonicalJsonProtocolAdapter();

  const deviceA: RegisteredProtocolDevice = {
    id: 'dev-1',
    organizationId: orgA,
    integrationConfigId: 'cfg-1',
    deviceIdentifier: 'IMEI-359999000000001',
    vehicleId: 'veh-1',
    status: 'ACTIVE',
    allowedProtocols: ['HTTP_WEBHOOK'],
  };

  it('decodes valid canonical packets and preserves sensor/protocol metadata', () => {
    const res = adapter.decodePacket({
      transport: 'HTTP_WEBHOOK',
      receivedAt: now,
      rawPayload: Buffer.from(
        JSON.stringify({
          deviceIdentifier: deviceA.deviceIdentifier,
          latitude: 19.076,
          longitude: 72.8777,
          speedKmh: 52.5,
          heading: 180,
          ignitionOn: true,
          fuelLevelPct: 68,
          recordedAt: '2026-12-15T11:59:30.000Z',
        }),
      ),
    });

    expect(res.readings).toHaveLength(1);
    expect(res.readings[0]!.deviceIdentifier).toBe(deviceA.deviceIdentifier);
    expect(res.readings[0]!.isSimulated).toBe(false);
    expect(res.rejectedReasons).toEqual([]);
  });

  it('rejects malformed JSON, invalid coordinates, empty packets, and out-of-window timestamps', () => {
    expect(() =>
      adapter.decodePacket({
        transport: 'HTTP_WEBHOOK',
        receivedAt: now,
        rawPayload: Buffer.from('{bad-json'),
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      adapter.decodePacket({
        transport: 'HTTP_WEBHOOK',
        receivedAt: now,
        rawPayload: Buffer.alloc(0),
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      adapter.decodePacket({
        transport: 'HTTP_WEBHOOK',
        receivedAt: now,
        rawPayload: Buffer.from(
          JSON.stringify({
            deviceIdentifier: deviceA.deviceIdentifier,
            latitude: 99.5,
            longitude: 72.87,
            recordedAt: '2026-12-15T11:59:00.000Z',
          }),
        ),
      }),
    ).toThrow(/invalid_coordinates/);

    expect(() =>
      adapter.decodePacket({
        transport: 'HTTP_WEBHOOK',
        receivedAt: now,
        rawPayload: Buffer.from(
          JSON.stringify({
            deviceIdentifier: deviceA.deviceIdentifier,
            latitude: 19.07,
            longitude: 72.87,
            recordedAt: '2020-01-01T00:00:00.000Z',
          }),
        ),
      }),
    ).toThrow(/invalid_or_out_of_window_timestamp/);

    expect(() =>
      adapter.decodePacket({
        transport: 'HTTP_WEBHOOK',
        receivedAt: now,
        rawPayload: Buffer.from(
          JSON.stringify({
            deviceIdentifier: deviceA.deviceIdentifier,
            latitude: 19.07,
            longitude: 72.87,
            recordedAt: '2026-12-15T13:00:00.000Z',
          }),
        ),
      }),
    ).toThrow(/invalid_or_out_of_window_timestamp/);
  });

  it('deduplicates repeated packets, handles reconnect bursts, and bounds cache memory under high frequency', () => {
    const dedup = new BoundedPacketDeduplicator(50);

    // Duplicate packet
    expect(dedup.isDuplicateAndMark(orgA, deviceA.deviceIdentifier, 'fp-1')).toBe(false);
    expect(dedup.isDuplicateAndMark(orgA, deviceA.deviceIdentifier, 'fp-1')).toBe(true);
    // Same fingerprint in a different org must NOT suppress Org B
    expect(dedup.isDuplicateAndMark(orgB, deviceA.deviceIdentifier, 'fp-1')).toBe(false);

    // High-frequency reconnect burst: 200 distinct frames stay strictly <= maxEntries (50)
    for (let i = 0; i < 200; i++) {
      expect(dedup.isDuplicateAndMark(orgA, deviceA.deviceIdentifier, `burst-${i}`)).toBe(false);
    }
    expect(dedup.size()).toBe(50);
  });

  it('rejects unknown, disabled, wrong-transport, spoofed, and cross-tenant devices', () => {
    expect(authorizeProtocolDevice(deviceA, orgA, 'HTTP_WEBHOOK', deviceA.deviceIdentifier, deviceA.deviceIdentifier).id).toBe('dev-1');
    expect(() => authorizeProtocolDevice(null, orgA, 'HTTP_WEBHOOK', 'UNKNOWN')).toThrow(UnauthorizedException);
    expect(() => authorizeProtocolDevice({ ...deviceA, status: 'DISABLED' }, orgA, 'HTTP_WEBHOOK', deviceA.deviceIdentifier)).toThrow(UnauthorizedException);
    expect(() => authorizeProtocolDevice(deviceA, orgB, 'HTTP_WEBHOOK', deviceA.deviceIdentifier)).toThrow(ForbiddenException);
    expect(() => authorizeProtocolDevice(deviceA, orgA, 'TCP', deviceA.deviceIdentifier)).toThrow(ForbiddenException);
    expect(() => authorizeProtocolDevice(deviceA, orgA, 'HTTP_WEBHOOK', deviceA.deviceIdentifier, 'OTHER-IMEI')).toThrow(ForbiddenException);
  });

  it('explicitly keeps GT06, UDP_TRACKER_BINARY, and MQTT_GENERIC blocked while default registry activates TELTONIKA_CODEC8 decoder', () => {
    const registry = new ProtocolAdapterRegistry();
    for (const code of ['SAMSARA', 'GEOTAB', 'TELTONIKA_CODEC8', 'UDP_TRACKER_BINARY', 'MQTT_GENERIC', 'GT06']) {
      const blocked = registry.get(code);
      expect(blocked.isImplemented).toBe(false);
      expect(blocked.blockedReason).toBeTruthy();
      expect(blocked.requiredExternalSpec).toBeTruthy();
      expect(() =>
        blocked.decodePacket({
          transport: blocked.transport,
          receivedAt: now,
          rawPayload: Buffer.from('test'),
        }),
      ).toThrow(/BLOCKED/);
    }

    const runtimeRegistry = createDefaultProtocolAdapterRegistry();
    expect(runtimeRegistry.get('TELTONIKA_CODEC8').isImplemented).toBe(true);
    expect(runtimeRegistry.get('GT06').isImplemented).toBe(false);
    expect(runtimeRegistry.get('UDP_TRACKER_BINARY').isImplemented).toBe(false);
    expect(runtimeRegistry.get('MQTT_GENERIC').isImplemented).toBe(false);
  });
});
