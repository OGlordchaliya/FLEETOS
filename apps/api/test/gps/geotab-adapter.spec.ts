import { BadRequestException, UnauthorizedException } from '@nestjs/common';
import { IngestProtocol, TelemetryDataSource } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { GeotabGpsAdapter } from '../../src/gps/adapters/geotab.adapter';

describe('D-05 MyGeotab JSON-RPC Adapter (unit & mock-HTTP; live DB BLOCKED)', () => {
  const baseCreds = {
    database: 'acme_fleet',
    userName: 'sync@acme.test',
    password: 'StrongGeotabPassword#2026',
  };

  it('validates credentials, requires password or sessionId, and blocks SSRF server URLs', () => {
    const adapter = new GeotabGpsAdapter();
    expect(() =>
      adapter.validateCredentials({ database: 'acme_fleet', userName: 'sync@acme.test' }),
    ).toThrow(BadRequestException);
    expect(() =>
      adapter.validateCredentials({ ...baseCreds, apiToken: 'samsara-key-should-fail' }),
    ).toThrow(BadRequestException);
    expect(() =>
      adapter.validateCredentials({ ...baseCreds, server: 'https://evil.example.com' }),
    ).toThrow(BadRequestException);
    expect(() =>
      adapter.validateCredentials({ ...baseCreds, server: 'http://my.geotab.com' }),
    ).toThrow(BadRequestException);
    expect(
      adapter.normalizeCredentials({
        database: 'acme_fleet',
        userName: 'sync@acme.test',
        sessionId: 'existing-session-id-1234',
      }),
    ).toMatchObject({ database: 'acme_fleet', sessionId: 'existing-session-id-1234' });
  });

  it('authenticates, follows cluster redirect, renews expired session once, and returns updatedCredentials', async () => {
    const fetchFn = vi
      .fn()
      // Initial GetFeed using stale sessionId returns InvalidUserException
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              name: 'JSONRPCError',
              message: 'InvalidUserException',
              errors: [{ name: 'InvalidUserException', message: 'Session expired' }],
            },
          }),
          { status: 200 },
        ),
      )
      // Re-authenticate returns fresh sessionId + cluster path redirect
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              credentials: {
                database: 'acme_fleet',
                userName: 'sync@acme.test',
                sessionId: 'renewed-session-token-999',
              },
              path: 'my23.geotab.com',
            },
          }),
          { status: 200 },
        ),
      )
      // Retried LogRecord GetFeed on redirected host succeeds
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              data: [
                {
                  device: { id: 'b1' },
                  dateTime: '2026-12-18T11:55:00.000Z',
                  latitude: 43.6532,
                  longitude: -79.3832,
                  speed: 65.5,
                },
              ],
              toVersion: '0000000000000045',
            },
          }),
          { status: 200 },
        ),
      )
      // StatusData GetFeed enriches odometer/ignition/fuel
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              data: [
                {
                  device: { id: 'b1' },
                  diagnostic: { id: 'DiagnosticOdometerId' },
                  dateTime: '2026-12-18T11:55:05.000Z',
                  data: 120500000,
                },
                {
                  device: { id: 'b1' },
                  diagnostic: { id: 'DiagnosticIgnitionId' },
                  dateTime: '2026-12-18T11:55:02.000Z',
                  data: 1,
                },
                {
                  device: { id: 'b1' },
                  diagnostic: { id: 'DiagnosticFuelLevelId' },
                  dateTime: '2026-12-18T11:55:10.000Z',
                  data: 62.5,
                },
              ],
              toVersion: '000000000000008A',
            },
          }),
          { status: 200 },
        ),
      );

    const adapter = new GeotabGpsAdapter({ fetchFn: fetchFn as typeof fetch });
    const outcome = await adapter.pollDevicesWithCursor({
      organizationId: '11111111-1111-4111-8111-111111111111',
      integrationConfigId: 'cfg-gt',
      credentials: { ...baseCreds, sessionId: 'stale-session-0000' },
      cursor: { logRecordFromVersion: '0000000000000001', statusDataFromVersion: '0000000000000001' },
    });

    expect(outcome.updatedCredentials?.['sessionId']).toBe('renewed-session-token-999');
    expect(outcome.updatedCredentials?.['server']).toBe('https://my23.geotab.com');
    expect(String(fetchFn.mock.calls[2]![0])).toBe('https://my23.geotab.com/apiv1');
    expect(outcome.nextCursor).toMatchObject({
      logRecordFromVersion: '0000000000000045',
      statusDataFromVersion: '000000000000008A',
    });
    expect(outcome.readings).toHaveLength(1);
    expect(outcome.readings[0]).toMatchObject({
      deviceIdentifier: 'b1',
      latitude: 43.6532,
      longitude: -79.3832,
      speedKmh: 65.5,
      heading: null,
      ignitionOn: true,
      odometerKm: 120500,
      fuelLevelPct: 62.5,
      ingestProtocol: IngestProtocol.HTTP_POLL,
      dataSource: TelemetryDataSource.OEM_API,
      isSimulated: false,
    });
  });

  it('rejects SSRF cluster redirects, maps Device records, and reports health honestly', async () => {
    const ssrfFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          result: {
            credentials: { database: 'acme_fleet', userName: 'sync@acme.test', sessionId: 'sess-ok-123' },
            path: '169.254.169.254',
          },
        }),
        { status: 200 },
      ),
    );
    const ssrfAdapter = new GeotabGpsAdapter({ fetchFn: ssrfFetch as typeof fetch });
    await expect(ssrfAdapter.listVehicles(baseCreds)).rejects.toThrow(BadRequestException);

    const devFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: [
              {
                id: 'b42',
                name: 'GO Unit 42',
                serialNumber: 'G9-SERIAL-42',
                vehicleIdentificationNumber: '1FTFW1ET5DFC10312',
                licensePlate: 'MH12AB1234',
                deviceType: 'GO9',
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              name: 'InvalidUserException',
              message: `Bad creds password=${baseCreds.password}`,
              errors: [{ name: 'InvalidUserException', message: 'Invalid login' }],
            },
          }),
          { status: 200 },
        ),
      );

    const adapter = new GeotabGpsAdapter({ fetchFn: devFetch as typeof fetch });
    const devices = await adapter.listVehicles({
      database: 'acme_fleet',
      userName: 'sync@acme.test',
      sessionId: 'valid-sess-12345',
    });
    expect(devices.devices[0]).toMatchObject({
      deviceIdentifier: 'b42',
      imeiOrSerial: 'G9-SERIAL-42',
      hardwareModel: 'GO9',
    });

    await expect(
      adapter.listVehicles({
        database: 'acme_fleet',
        userName: 'sync@acme.test',
        sessionId: 'bad-sess-12345',
      }),
    ).rejects.toThrow(UnauthorizedException);
  });

  it('selects nearest StatusData diagnostic within +/-60s and returns updatedCredentials from checkAccountHealth', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              data: [
                {
                  device: { id: 'b1' },
                  dateTime: '2026-12-18T11:55:00.000Z',
                  latitude: 43.65,
                  longitude: -79.38,
                  speed: 40,
                },
              ],
              toVersion: '0002',
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              data: [
                {
                  device: { id: 'b1' },
                  diagnostic: { id: 'DiagnosticOdometerId' },
                  dateTime: '2026-12-18T11:55:02.000Z',
                  data: 10000000,
                },
                {
                  device: { id: 'b1' },
                  diagnostic: { id: 'DiagnosticOdometerId' },
                  dateTime: '2026-12-18T11:55:50.000Z',
                  data: 99999000,
                },
              ],
              toVersion: '0003',
            },
          }),
          { status: 200 },
        ),
      )
      // checkAccountHealth re-authenticates after stale session
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              name: 'JSONRPCError',
              message: 'Session expired',
              errors: [{ name: 'InvalidUserException', message: 'Expired' }],
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              credentials: {
                database: 'acme_fleet',
                userName: 'sync@acme.test',
                sessionId: 'health-renewed-sess-456',
              },
              path: 'ThisServer',
            },
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ result: [] }), { status: 200 }));

    const adapter = new GeotabGpsAdapter({ fetchFn: fetchFn as typeof fetch });
    const out = await adapter.pollDevicesWithCursor({
      organizationId: '11111111-1111-4111-8111-111111111111',
      integrationConfigId: 'cfg-gt',
      credentials: { ...baseCreds, sessionId: 'sess-valid' },
      cursor: {},
    });
    expect(out.readings[0]?.odometerKm).toBe(10000); // 2s delta beats 50s delta

    const health = await adapter.checkAccountHealth({ ...baseCreds, sessionId: 'stale-sess' });
    expect(health.healthy).toBe(true);
    expect(health.updatedCredentials?.['sessionId']).toBe('health-renewed-sess-456');
  });

  it('rejects malformed non-hex feed version cursors and skips invalid coordinate rows cleanly', async () => {
    const adapter = new GeotabGpsAdapter({
      fetchFn: vi.fn().mockResolvedValueOnce(
        new Response(JSON.stringify({ result: { data: [], toVersion: 'invalid;drop' } }), { status: 200 }),
      ) as typeof fetch,
    });

    await expect(
      adapter.pollDevicesWithCursor({
        organizationId: '11111111-1111-4111-8111-111111111111',
        integrationConfigId: 'cfg-bad-ver',
        credentials: { ...baseCreds, sessionId: 'sess-valid' },
      }),
    ).rejects.toThrow(BadRequestException);

    expect(
      adapter.normalizePayload([
        { device: { id: 'b1' }, latitude: Number.NaN, longitude: 10, dateTime: '2026-12-20T00:00:00Z' },
        { device: { id: '' }, latitude: 10, longitude: 10, dateTime: '2026-12-20T00:00:00Z' },
        { device: { id: 'b2' }, latitude: 19.076, longitude: 72.8777, dateTime: '2026-12-20T00:00:00Z' },
      ]),
    ).toHaveLength(1);
  });

  it('paginates StatusData GetFeed across multiple 500-row pages without dropping diagnostic enrichment', async () => {
    const page1Stats = Array.from({ length: 500 }, (_, i) => ({
      device: { id: `other-${i}` },
      diagnostic: { id: 'DiagnosticOdometerId' },
      dateTime: '2026-12-18T11:50:00.000Z',
      data: 1000,
    }));

    const fetchFn = vi
      .fn()
      // LogRecord page 1
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              data: [
                {
                  device: { id: 'b-page2' },
                  latitude: 43.7,
                  longitude: -79.4,
                  speed: 70,
                  dateTime: '2026-12-18T11:55:00.000Z',
                },
              ],
              toVersion: '0000000000000010',
            },
          }),
          { status: 200 },
        ),
      )
      // StatusData page 1 (500 rows triggers page 2)
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              data: page1Stats,
              toVersion: '0000000000000020',
            },
          }),
          { status: 200 },
        ),
      )
      // StatusData page 2 contains diagnostic matching b-page2
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            result: {
              data: [
                {
                  device: { id: 'b-page2' },
                  diagnostic: { id: 'DiagnosticOdometerId' },
                  dateTime: '2026-12-18T11:55:02.000Z',
                  data: 88500000,
                },
              ],
              toVersion: '0000000000000030',
            },
          }),
          { status: 200 },
        ),
      );

    const adapter = new GeotabGpsAdapter({ fetchFn: fetchFn as typeof fetch });
    const out = await adapter.pollDevicesWithCursor({
      organizationId: '11111111-1111-4111-8111-111111111111',
      integrationConfigId: 'cfg-gt-pages',
      credentials: { ...baseCreds, sessionId: 'sess-valid' },
      cursor: {},
    });

    expect(out.nextCursor).toMatchObject({
      logRecordFromVersion: '0000000000000010',
      statusDataFromVersion: '0000000000000030',
    });
    expect(out.readings[0]?.odometerKm).toBe(88500);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('strips trailing /apiv1 from MyGeotab redirect server paths and propagates network abort failures', async () => {
    const calledUrls: string[] = [];
    const fetchFn = vi
      .fn()
      .mockImplementationOnce(async (input: string) => {
        calledUrls.push(input);
        return new Response(
          JSON.stringify({
            result: {
              path: 'https://my456.geotab.com/apiv1/',
              credentials: {
                database: 'acme_fleet',
                userName: 'sync@acme.test',
                sessionId: 'sess-redirect-clean',
              },
            },
          }),
          { status: 200 },
        );
      })
      .mockImplementationOnce(async (input: string) => {
        calledUrls.push(input);
        return new Response(
          JSON.stringify({
            result: {
              data: [],
              toVersion: '0000000000000050',
            },
          }),
          { status: 200 },
        );
      })
      .mockImplementationOnce(async (input: string) => {
        calledUrls.push(input);
        return new Response(
          JSON.stringify({
            result: {
              data: [],
              toVersion: '0000000000000051',
            },
          }),
          { status: 200 },
        );
      });

    const adapter = new GeotabGpsAdapter({ fetchFn: fetchFn as typeof fetch });
    const out = await adapter.pollDevicesWithCursor({
      organizationId: '11111111-1111-4111-8111-111111111111',
      integrationConfigId: 'cfg-redirect',
      credentials: {
        ...baseCreds,
        server: 'https://my.geotab.com/apiv1',
      },
      cursor: {},
    });
    expect(out.nextCursor).toMatchObject({
      logRecordFromVersion: '0000000000000050',
      statusDataFromVersion: '0000000000000051',
    });
    expect(calledUrls).toEqual([
      'https://my.geotab.com/apiv1',
      'https://my456.geotab.com/apiv1',
      'https://my456.geotab.com/apiv1',
    ]);

    const timeoutAdapter = new GeotabGpsAdapter({
      fetchFn: vi
        .fn()
        .mockRejectedValue(Object.assign(new Error('Request timed out'), { name: 'AbortError' })) as typeof fetch,
    });
    await expect(
      timeoutAdapter.pollDevicesWithCursor({
        organizationId: '11111111-1111-4111-8111-111111111111',
        integrationConfigId: 'cfg-timeout',
        credentials: { ...baseCreds, sessionId: 'sess-valid' },
      }),
    ).rejects.toThrow();
  });
});
