import { BadRequestException, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { IngestProtocol, TelemetryDataSource } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { SamsaraGpsAdapter } from '../../src/gps/adapters/samsara.adapter';
import { assertAllowedOemBaseUrl } from '../../src/gps/adapters/oem-http-client';

describe('D-04 Samsara API v2 Adapter (unit & mock-HTTP; live sandbox BLOCKED)', () => {
  const token = 'samsara_api_test_token_1234567890';
  const rawKeyBytes = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8');
  const base64Secret = rawKeyBytes.toString('base64');

  it('validates credentials and blocks SSRF / insecure / non-samsara baseUrl values', () => {
    const adapter = new SamsaraGpsAdapter();
    expect(() => adapter.validateCredentials({})).toThrow(BadRequestException);
    expect(() => adapter.validateCredentials({ apiToken: 'short' })).toThrow(BadRequestException);
    expect(() => adapter.validateCredentials({ apiToken: token, mode: 'dev_simulator' })).toThrow(
      BadRequestException,
    );
    expect(
      adapter.normalizeCredentials({
        apiToken: `  ${token}  `,
        webhookSecret: base64Secret,
        baseUrl: 'https://api.eu.samsara.com/',
      }),
    ).toEqual({
      apiToken: token,
      webhookSecret: base64Secret,
      baseUrl: 'https://api.eu.samsara.com',
    });

    expect(() => assertAllowedOemBaseUrl('http://api.samsara.com')).toThrow(BadRequestException);
    expect(() => assertAllowedOemBaseUrl('https://127.0.0.1/api')).toThrow(BadRequestException);
    expect(() => assertAllowedOemBaseUrl('https://169.254.169.254/latest/meta-data')).toThrow(
      BadRequestException,
    );
    expect(() =>
      adapter.validateCredentials({ apiToken: token, baseUrl: 'https://evil.example.com' }),
    ).toThrow(BadRequestException);
  });

  it('verifies X-Samsara-Signature using base64-decoded secretKey and enforces replay window', () => {
    const adapter = new SamsaraGpsAdapter();
    const now = new Date('2026-12-18T12:00:00.000Z');
    const ts = String(Math.floor(now.getTime() / 1000));
    const rawBody = Buffer.from('{"data":{"vehicle":{"id":"veh-1"}}}', 'utf8');
    const validHex = createHmac('sha256', rawKeyBytes)
      .update(Buffer.concat([Buffer.from(`v1:${ts}:`, 'utf8'), rawBody]))
      .digest('hex');

    const verified = adapter.verifyWebhookRequest({
      rawBody,
      secret: base64Secret,
      headers: {
        webhookTimestamp: ts,
        webhookSignature: `v1=${validHex}`,
        webhookId: 'evt-12345',
      },
      now,
    });
    expect(verified.replayKey).toHaveLength(64);

    // Signing with raw base64 string instead of decoded bytes MUST fail.
    const wrongHex = createHmac('sha256', base64Secret)
      .update(Buffer.concat([Buffer.from(`v1:${ts}:`, 'utf8'), rawBody]))
      .digest('hex');
    expect(() =>
      adapter.verifyWebhookRequest({
        rawBody,
        secret: base64Secret,
        headers: { webhookTimestamp: ts, webhookSignature: `v1=${wrongHex}` },
        now,
      }),
    ).toThrow(UnauthorizedException);

    // Expired timestamp outside +/-5m window MUST fail.
    const staleTs = String(Math.floor(now.getTime() / 1000) - 600);
    expect(() =>
      adapter.verifyWebhookRequest({
        rawBody,
        secret: base64Secret,
        headers: { webhookTimestamp: staleTs, webhookSignature: `v1=${validHex}` },
        now,
      }),
    ).toThrow(UnauthorizedException);
  });

  it('paginates vehicles and stats feed (including empty page with hasNextPage=true) and converts units cleanly', async () => {
    const fetchFn = vi
      .fn()
      // Page 1: vehicles
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: '101', name: 'Truck 1', serial: 'VG34-001', vin: '1HGCM82633A004352' }],
            pagination: { endCursor: 'v-c1', hasNextPage: true },
          }),
          { status: 200 },
        ),
      )
      // Page 2: vehicles
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [{ id: '102', name: 'Truck 2', serial: 'VG34-002' }],
            pagination: { endCursor: 'v-c2', hasNextPage: false },
          }),
          { status: 200 },
        ),
      )
      // Page 1: feed returns empty page with hasNextPage=true (official Samsara behavior)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [],
            pagination: { endCursor: 'f-c1', hasNextPage: true },
          }),
          { status: 200 },
        ),
      )
      // Page 2: feed returns real stat arrays + mph + meters
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [
              {
                id: '101',
                name: 'Truck 1',
                gps: {
                  time: '2026-12-18T11:58:00Z',
                  latitude: 37.7749,
                  longitude: -122.4194,
                  speedMilesPerHour: 50,
                  headingDegrees: 180,
                  isEcuSpeed: true,
                },
                engineStates: [
                  { time: '2026-12-18T11:50:00Z', value: 'Off' },
                  { time: '2026-12-18T11:58:00Z', value: 'On' },
                ],
                obdOdometerMeters: [{ time: '2026-12-18T11:58:00Z', value: 15425000 }],
                fuelPercents: [{ time: '2026-12-18T11:58:00Z', value: 76 }],
              },
            ],
            pagination: { endCursor: 'f-c2', hasNextPage: false },
          }),
          { status: 200 },
        ),
      );

    const adapter = new SamsaraGpsAdapter({ fetchFn: fetchFn as typeof fetch });
    const vehicles = await adapter.listVehicles({ apiToken: token });
    expect(vehicles).toHaveLength(2);
    expect(vehicles[0]).toMatchObject({ deviceIdentifier: '101', imeiOrSerial: 'VG34-001' });

    const feed = await adapter.pollDevicesWithCursor({
      organizationId: '11111111-1111-4111-8111-111111111111',
      integrationConfigId: 'cfg-1',
      credentials: { apiToken: token },
      cursor: { endCursor: 'f-c0' },
    });
    expect(feed.pagesFetched).toBe(2);
    expect(feed.nextCursor['endCursor']).toBe('f-c2');
    expect(feed.readings).toHaveLength(1);
    expect(feed.readings[0]).toMatchObject({
      deviceIdentifier: '101',
      latitude: 37.7749,
      longitude: -122.4194,
      speedKmh: 80.47,
      heading: 180,
      ignitionOn: true,
      odometerKm: 15425,
      fuelLevelPct: 76,
      ingestProtocol: IngestProtocol.HTTP_POLL,
      dataSource: TelemetryDataSource.OEM_API,
      isSimulated: false,
    });
    expect(String(fetchFn.mock.calls[2]![0])).toContain('after=f-c0');
    expect(String(fetchFn.mock.calls[3]![0])).toContain('after=f-c1');
  });

  it('retries HTTP 429 honoring Retry-After and transient 503, fails fast on 401 without leaking token', async () => {
    const sleepFn = vi.fn().mockResolvedValue(undefined);
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('{}', { status: 429, headers: { 'retry-after': '2' } }),
      )
      .mockResolvedValueOnce(new Response('{}', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: [], pagination: { hasNextPage: false } }), {
          status: 200,
        }),
      );

    const adapter = new SamsaraGpsAdapter({
      fetchFn: fetchFn as typeof fetch,
      sleepFn,
      baseBackoffMs: 25,
    });
    const ok = await adapter.listVehicles({ apiToken: token });
    expect(ok).toEqual([]);
    expect(sleepFn).toHaveBeenNthCalledWith(1, 2000);
    expect(sleepFn).toHaveBeenNthCalledWith(2, 50);

    // 401 fails fast without retries and never leaks token
    const unauthFetch = vi.fn().mockResolvedValue(new Response(token, { status: 401 }));
    const unauthAdapter = new SamsaraGpsAdapter({
      fetchFn: unauthFetch as typeof fetch,
      sleepFn: vi.fn(),
    });
    await expect(unauthAdapter.listVehicles({ apiToken: token })).rejects.toThrow(
      UnauthorizedException,
    );
    expect(unauthFetch).toHaveBeenCalledTimes(1);

    const health = await unauthAdapter.checkAccountHealth({ apiToken: token });
    expect(health.healthy).toBe(false);
    expect(health.detail).not.toContain(token);

    // Exhausted 503 surfaces ServiceUnavailableException
    const downFetch = vi.fn().mockImplementation(async () => new Response('{}', { status: 503 }));
    const downAdapter = new SamsaraGpsAdapter({
      fetchFn: downFetch as typeof fetch,
      sleepFn: vi.fn().mockResolvedValue(undefined),
      maxRetries: 2,
      baseBackoffMs: 10,
    });
    await expect(downAdapter.listVehicles({ apiToken: token })).rejects.toThrow(
      ServiceUnavailableException,
    );
    expect(downFetch).toHaveBeenCalledTimes(3);
  });

  it('breaks out of repeated endCursor loops even when hasNextPage stays true', async () => {
    const fetchFn = vi.fn().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            data: [],
            pagination: { endCursor: 'stuck-cursor', hasNextPage: true },
          }),
          { status: 200 },
        ),
    );
    const adapter = new SamsaraGpsAdapter({ fetchFn: fetchFn as typeof fetch });
    const feed = await adapter.pollDevicesWithCursor({
      organizationId: '11111111-1111-4111-8111-111111111111',
      integrationConfigId: 'cfg-loop',
      credentials: { apiToken: token },
      cursor: { endCursor: 'stuck-cursor' },
    });
    expect(feed.pagesFetched).toBe(1);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('rejects malformed control-character or oversized remote pagination cursors', async () => {
    const adapter = new SamsaraGpsAdapter({
      fetchFn: vi.fn().mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [],
            pagination: { endCursor: 'bad\r\ncursor', hasNextPage: true },
          }),
          { status: 200 },
        ),
      ).mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            data: [],
            pagination: { endCursor: 'x'.repeat(2049), hasNextPage: true },
          }),
          { status: 200 },
        ),
      ) as typeof fetch,
    });
    await expect(
      adapter.pollDevicesWithCursor({
        organizationId: '11111111-1111-4111-8111-111111111111',
        integrationConfigId: 'cfg-bad',
        credentials: { apiToken: token },
      }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      adapter.pollDevicesWithCursor({
        organizationId: '11111111-1111-4111-8111-111111111111',
        integrationConfigId: 'cfg-bad',
        credentials: { apiToken: token },
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects malformed X-Samsara-Event-Id replay headers containing whitespace or short values', () => {
    const adapter = new SamsaraGpsAdapter();
    const now = new Date('2026-12-18T12:00:00.000Z');
    const ts = String(Math.floor(now.getTime() / 1000));
    const rawBody = Buffer.from(JSON.stringify({ eventType: 'VehicleStatsUpdated', data: [] }), 'utf8');
    const sigHex = createHmac('sha256', rawKeyBytes)
      .update(Buffer.concat([Buffer.from(`v1:${ts}:`, 'utf8'), rawBody]))
      .digest('hex');

    expect(() =>
      adapter.verifyWebhookRequest({
        rawBody,
        secret: base64Secret,
        headers: {
          webhookTimestamp: ts,
          webhookSignature: `v1=${sigHex}`,
          webhookId: 'bad event id with spaces',
        },
        now,
      }),
    ).toThrow(UnauthorizedException);
  });

  it('rejects corrupt non-base64 or short webhookSecret on normalizeCredentials and handles timeout/malformed payloads cleanly', async () => {
    const adapter = new SamsaraGpsAdapter({
      fetchFn: vi.fn().mockRejectedValue(Object.assign(new Error('Aborted'), { name: 'AbortError' })) as typeof fetch,
    });

    expect(() =>
      adapter.normalizeCredentials({
        apiToken: 'samsara_valid_api_token_123456',
        webhookSecret: 'not!valid!base64!',
      }),
    ).toThrow(BadRequestException);

    expect(() =>
      adapter.normalizeCredentials({
        apiToken: 'samsara_valid_api_token_123456',
        webhookSecret: Buffer.from('short-key').toString('base64'),
      }),
    ).toThrow(BadRequestException);

    expect(() => adapter.normalizePayload('not-an-object')).toThrow(BadRequestException);

    await expect(
      adapter.pollDevicesWithCursor({
        organizationId: '11111111-1111-4111-8111-111111111111',
        integrationConfigId: 'cfg-timeout',
        credentials: { apiToken: 'samsara_valid_api_token_123456' },
      }),
    ).rejects.toThrow();
  });
});
