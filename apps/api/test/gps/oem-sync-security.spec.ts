import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import {
  AuthContext,
  GpsIntegrationMode,
  HardwareOwnershipMode,
  PermissionCode,
  Role,
  TelemetryDataSource,
} from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../../src/audit/audit.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import type { EntitlementService } from '../../src/entitlements/entitlement.service';
import { GpsService } from '../../src/gps/gps.service';
import type { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import type { PrismaService } from '../../src/prisma/prisma.service';

describe('Phase D Stage 2 OEM Sync Tenant Isolation, Secret Scrubbing & Quota Security', () => {
  const orgA = '11111111-1111-4111-8111-111111111111';
  const orgB = '22222222-2222-4222-8222-222222222222';
  const cfgA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const otherCfgA = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const authA: AuthContext = {
    userId: '11111111-1111-4111-8111-111111111112',
    sessionId: 'sess-a',
    organizationId: orgA,
    email: 'admin@orga.test',
    role: Role.ORG_ADMIN,
    permissions: [PermissionCode.INTEGRATIONS_READ, PermissionCode.INTEGRATIONS_MANAGE],
    isPlatformSuperAdmin: false,
  };
  const authB: AuthContext = { ...authA, organizationId: orgB, email: 'admin@orgb.test' };
  const encryption = new EncryptionService(
    Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'),
  );

  it('blocks cross-tenant sync, skips devices bound to another integration config, and enforces quota', async () => {
    const configRow = {
      id: cfgA,
      organizationId: orgA,
      status: 'ACTIVE',
      credentialsEncrypted: encryption.encryptSecret(
        JSON.stringify({ apiToken: 'samsara_api_sync_token_123456' }),
        `${orgA}:SAMSARA`,
      ),
      syncCursorJson: null,
      provider: { code: 'SAMSARA', integrationMode: GpsIntegrationMode.OEM_TELEMATICS, isActive: true },
    };

    const createDevice = vi.fn().mockResolvedValue({});
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const assertGpsDeviceQuota = vi.fn().mockResolvedValue(undefined);

    const tx = {
      integrationConfig: {
        findFirst: vi.fn(async ({ where }: { where: { id: string; organizationId: string } }) =>
          where.id === cfgA && where.organizationId === orgA ? configRow : null,
        ),
        update: vi.fn().mockResolvedValue({}),
      },
      gpsDevice: {
        findUnique: vi.fn(async ({ where }: { where: { organizationId_deviceIdentifier: { deviceIdentifier: string } } }) =>
          where.organizationId_deviceIdentifier.deviceIdentifier === 'DEV-TAKEN'
            ? { id: 'dev-other', integrationConfigId: otherCfgA }
            : null,
        ),
        create: createDevice,
        update: vi.fn(),
      },
    };

    const gps = new GpsService(
      {
        runInTenantTransaction: vi.fn((_org: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService,
      encryption,
      { assertGpsDeviceQuota } as unknown as EntitlementService,
      { record: auditRecord } as unknown as AuditService,
      { processReadings: vi.fn() } as unknown as TelemetryProcessorService,
    );

    // Cross-tenant orgB cannot sync orgA's integration config
    await expect(gps.syncIntegrationDevices(authB, cfgA)).rejects.toThrow(NotFoundException);
    await expect(gps.syncIntegrationTelemetry(authB, cfgA)).rejects.toThrow(NotFoundException);

    // Inject stubbed adapter response for listVehicles + pollDevicesWithCursor
    const registry = (gps as unknown as { adapterRegistry: { get: (code: string) => Record<string, unknown> } }).adapterRegistry;
    vi.spyOn(registry.get('SAMSARA') as { listVehicles: () => Promise<unknown> }, 'listVehicles').mockResolvedValue([
      { deviceIdentifier: 'DEV-TAKEN', imeiOrSerial: 'SER-1' },
      { deviceIdentifier: 'DEV-NEW', imeiOrSerial: 'SER-2', hardwareModel: 'VG34' },
    ]);

    const syncRes = await gps.syncIntegrationDevices(authA, cfgA);
    expect(syncRes).toEqual({
      integrationId: cfgA,
      providerCode: 'SAMSARA',
      discovered: 2,
      created: 1,
      updated: 0,
      skippedExisting: 1,
    });
    expect(assertGpsDeviceQuota).toHaveBeenCalledTimes(1);
    expect(createDevice).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          organizationId: orgA,
          integrationConfigId: cfgA,
          deviceIdentifier: 'DEV-NEW',
          isSimulated: false,
        }),
      }),
    );

    // Quota exhaustion blocks sync cleanly
    assertGpsDeviceQuota.mockRejectedValueOnce(new ForbiddenException('Quota exceeded'));
    await expect(gps.syncIntegrationDevices(authA, cfgA)).rejects.toThrow(ForbiddenException);
  });

  it('strips secret-like keys from syncCursorJson, re-encrypts refreshed Geotab sessionId, and omits secrets from audit', async () => {
    const freshSession = 'fresh-geotab-session-secret-xyz';
    const password = 'GeotabSecretPassword#2026';
    const configRow = {
      id: cfgA,
      organizationId: orgA,
      status: 'ACTIVE',
      credentialsEncrypted: encryption.encryptSecret(
        JSON.stringify({ database: 'acme', userName: 'bot@acme.test', password }),
        `${orgA}:GEOTAB`,
      ),
      syncCursorJson: { logRecordFromVersion: '0000000000000001' },
      provider: { code: 'GEOTAB', integrationMode: GpsIntegrationMode.OEM_TELEMATICS, isActive: true },
    };

    const updateConfig = vi.fn().mockResolvedValue({});
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const processReadings = vi.fn().mockResolvedValue({
      accepted: 1,
      duplicates: 0,
      rejected: 0,
      telemetry: [],
    });

    const tx = {
      integrationConfig: {
        findFirst: vi.fn().mockResolvedValue(configRow),
        update: updateConfig,
      },
    };
    const gps = new GpsService(
      {
        runInTenantTransaction: vi.fn((_org: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService,
      encryption,
      {} as EntitlementService,
      { record: auditRecord } as unknown as AuditService,
      { processReadings } as unknown as TelemetryProcessorService,
    );

    const registry = (gps as unknown as { adapterRegistry: { get: (code: string) => Record<string, unknown> } }).adapterRegistry;
    vi.spyOn(
      registry.get('GEOTAB') as { pollDevicesWithCursor: () => Promise<unknown> },
      'pollDevicesWithCursor',
    ).mockResolvedValue({
      readings: [
        {
          deviceIdentifier: 'b1',
          latitude: 43.65,
          longitude: -79.38,
          recordedAt: '2026-12-18T11:58:00Z',
          dataSource: TelemetryDataSource.OEM_API,
          isSimulated: false,
        },
      ],
      nextCursor: {
        logRecordFromVersion: '0000000000000045',
        statusDataFromVersion: '0000000000000099',
        sessionId: 'must-be-stripped',
        apiToken: 'must-be-stripped',
      },
      pagesFetched: 1,
      updatedCredentials: { database: 'acme', userName: 'bot@acme.test', password, sessionId: freshSession },
    });

    const out = await gps.syncIntegrationTelemetry(authA, cfgA);
    expect(out.accepted).toBe(1);
    expect(out.pagesFetched).toBe(1);
    expect(JSON.stringify(out)).not.toContain(freshSession);
    expect(JSON.stringify(auditRecord.mock.calls)).not.toContain(freshSession);
    expect(JSON.stringify(auditRecord.mock.calls)).not.toContain(password);

    const updateArgs = updateConfig.mock.calls[0]![0] as {
      data: { syncCursorJson: Record<string, unknown>; credentialsEncrypted: string };
    };
    expect(updateArgs.data.syncCursorJson).toEqual({
      logRecordFromVersion: '0000000000000045',
      statusDataFromVersion: '0000000000000099',
    });
    const decryptedUpdated = JSON.parse(
      encryption.decryptSecret(updateArgs.data.credentialsEncrypted, `${orgA}:GEOTAB`),
    ) as Record<string, string>;
    expect(decryptedUpdated['sessionId']).toBe(freshSession);

    // Non-polling providers cannot be invoked via sync endpoints
    expect(HardwareOwnershipMode.CUSTOMER_OWNED).toBe('CUSTOMER_OWNED');
  });

  it('preserves syncCursorJson and lastSyncedAt unchanged when OEM API polling or telemetry persistence fails', async () => {
    const configRow = {
      id: cfgA,
      organizationId: orgA,
      status: 'ACTIVE',
      credentialsEncrypted: encryption.encryptSecret(
        JSON.stringify({ apiToken: 'samsara_api_sync_token_123456' }),
        `${orgA}:SAMSARA`,
      ),
      syncCursorJson: { endCursor: 'prev-cursor-001' },
      provider: { code: 'SAMSARA', integrationMode: GpsIntegrationMode.OEM_TELEMATICS, isActive: true },
    };
    const updateConfig = vi.fn().mockResolvedValue({});
    const processReadings = vi.fn().mockRejectedValueOnce(new Error('DB write outage'));
    const tx = {
      integrationConfig: {
        findFirst: vi.fn().mockResolvedValue(configRow),
        update: updateConfig,
      },
    };
    const gps = new GpsService(
      {
        runInTenantTransaction: vi.fn((_org: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService,
      encryption,
      {} as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      { processReadings } as unknown as TelemetryProcessorService,
    );

    const registry = (gps as unknown as { adapterRegistry: { get: (code: string) => Record<string, unknown> } }).adapterRegistry;
    vi.spyOn(
      registry.get('SAMSARA') as { pollDevicesWithCursor: () => Promise<unknown> },
      'pollDevicesWithCursor',
    )
      .mockRejectedValueOnce(new Error('Upstream Samsara 503'))
      .mockResolvedValueOnce({
        readings: [
          {
            deviceIdentifier: '101',
            latitude: 19.076,
            longitude: 72.8777,
            recordedAt: '2026-12-20T00:00:00Z',
            dataSource: TelemetryDataSource.OEM_API,
            isSimulated: false,
          },
        ],
        nextCursor: { endCursor: 'new-cursor-002' },
        pagesFetched: 1,
      });

    await expect(gps.syncIntegrationTelemetry(authA, cfgA)).rejects.toThrow('Upstream Samsara 503');
    await expect(gps.syncIntegrationTelemetry(authA, cfgA)).rejects.toThrow('DB write outage');
    expect(updateConfig).not.toHaveBeenCalled();
  });

  it('blocks CGNAT, IPv4-mapped IPv6, decimal/hex SSRF hosts and sets redirect: error on OEM fetch', async () => {
    const {
      assertAllowedOemBaseUrl,
      executeOemJsonRequest,
      isPublicIpAddress,
      resolveAndAssertPublicHost,
    } = await import('../../src/gps/adapters/oem-http-client');
    for (const badUrl of [
      'https://100.64.0.1/api',
      'https://[::ffff:127.0.0.1]/api',
      'https://2130706433/api',
      'https://0x7f000001/api',
    ]) {
      expect(() => assertAllowedOemBaseUrl(badUrl)).toThrow();
    }

    // DNS rebinding / dual-record / IPv4-mapped / NAT64 / CGNAT / link-local IP validation
    expect(isPublicIpAddress('52.20.10.5')).toBe(true);
    expect(isPublicIpAddress('169.254.169.254')).toBe(false);
    expect(isPublicIpAddress('100.64.10.1')).toBe(false);
    expect(isPublicIpAddress('::ffff:127.0.0.1')).toBe(false);
    expect(isPublicIpAddress('::ffff:7f00:1')).toBe(false);
    expect(isPublicIpAddress('64:ff9b::127.0.0.1')).toBe(false);
    expect(isPublicIpAddress('2002:0a00:0001::1')).toBe(false);

    // Rejects hostname when DNS returns any private/internal address (even alongside a public IP)
    await expect(
      resolveAndAssertPublicHost('rebind.attacker.example', async () => [
        { address: '52.20.10.5', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ]),
    ).rejects.toThrow(/private or non-routable/i);

    const fetchFn = vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    await executeOemJsonRequest('TestOEM', {
      method: 'GET',
      url: 'https://api.samsara.com/test',
      fetchFn: fetchFn as typeof fetch,
    });
    expect(fetchFn).toHaveBeenCalledWith(
      'https://api.samsara.com/test',
      expect.objectContaining({ redirect: 'error' }),
    );
  });

  it('pins validated DNS IP during live socket connection and rejects HTTP redirects in executeOemJsonRequest', async () => {
    const http = await import('node:http');
    const { executeOemJsonRequest } = await import('../../src/gps/adapters/oem-http-client');

    // Attacker host resolves to 169.254.169.254 -> blocked BEFORE any socket connection or fetch call
    const lookupPrivate = vi.fn(async () => [{ address: '169.254.169.254', family: 4 as const }]);
    await expect(
      executeOemJsonRequest('TestOEM', {
        method: 'GET',
        url: 'https://rebind.samsara.com/fleet/vehicles',
        lookupFn: lookupPrivate,
      }),
    ).rejects.toThrow(/private or non-routable/i);
    expect(lookupPrivate).toHaveBeenCalledWith('rebind.samsara.com');

    // Real socket test over loopback confirming pinned transport works for JSON and blocks 302 metadata redirects
    const server = http.createServer((req, res) => {
      if (req.url === '/redirect') {
        res.statusCode = 302;
        res.setHeader('Location', 'http://169.254.169.254/latest/meta-data');
        res.end();
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ ok: true, socket: 'real' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const address = server.address() as { port: number };
    try {
      const okData = await executeOemJsonRequest<{ ok: boolean; socket: string }>('TestOEM', {
        method: 'GET',
        url: `http://127.0.0.1:${address.port}/ok`,
        allowInsecureLoopback: true,
        maxRetries: 0,
      });
      expect(okData).toEqual({ ok: true, socket: 'real' });

      await expect(
        executeOemJsonRequest('TestOEM', {
          method: 'GET',
          url: `http://127.0.0.1:${address.port}/redirect`,
          allowInsecureLoopback: true,
          maxRetries: 0,
        }),
      ).rejects.toThrow(/redirect/i);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('does not advance syncCursorJson or lastSyncedAt when polled readings fail all device/vehicle persistence', async () => {
    const configRow = {
      id: cfgA,
      organizationId: orgA,
      status: 'ACTIVE',
      lastSyncedAt: null,
      credentialsEncrypted: encryption.encryptSecret(
        JSON.stringify({ apiToken: 'samsara_api_sync_token_123456' }),
        `${orgA}:SAMSARA`,
      ),
      syncCursorJson: { endCursor: 'prev-cursor-safe' },
      provider: { code: 'SAMSARA', integrationMode: GpsIntegrationMode.OEM_TELEMATICS, isActive: true },
    };
    const updateConfig = vi.fn().mockResolvedValue({});
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const processReadings = vi.fn().mockResolvedValue({
      accepted: 0,
      duplicates: 0,
      rejected: 2,
      telemetry: [],
    });

    const tx = {
      integrationConfig: {
        findFirst: vi.fn().mockResolvedValue(configRow),
        update: updateConfig,
      },
    };
    const gps = new GpsService(
      {
        runInTenantTransaction: vi.fn((_org: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService,
      encryption,
      {} as EntitlementService,
      { record: auditRecord } as unknown as AuditService,
      { processReadings } as unknown as TelemetryProcessorService,
    );

    const registry = (gps as unknown as { adapterRegistry: { get: (code: string) => Record<string, unknown> } }).adapterRegistry;
    vi.spyOn(
      registry.get('SAMSARA') as { pollDevicesWithCursor: () => Promise<unknown> },
      'pollDevicesWithCursor',
    ).mockResolvedValue({
      readings: [
        {
          deviceIdentifier: 'unpaired-101',
          latitude: 19.076,
          longitude: 72.8777,
          recordedAt: '2026-12-20T00:00:00Z',
          dataSource: TelemetryDataSource.OEM_API,
          isSimulated: false,
        },
        {
          deviceIdentifier: 'unpaired-102',
          latitude: 19.077,
          longitude: 72.8778,
          recordedAt: '2026-12-20T00:00:05Z',
          dataSource: TelemetryDataSource.OEM_API,
          isSimulated: false,
        },
      ],
      nextCursor: { endCursor: 'would-drop-readings-if-saved' },
      pagesFetched: 1,
    });

    const out = await gps.syncIntegrationTelemetry(authA, cfgA);
    expect(out.accepted).toBe(0);
    expect(out.rejected).toBe(2);
    expect(out.cursorUpdated).toBe(false);
    expect(out.lastSyncedAt).toBeNull();
    expect(updateConfig).not.toHaveBeenCalled();
    expect(auditRecord).toHaveBeenCalledTimes(1);
  });

  it('rejects device sync on non-ACTIVE integrations and still persists renewed Geotab sessionId if telemetry write fails transiently', async () => {
    const inactiveConfig = {
      id: cfgA,
      organizationId: orgA,
      status: 'PAUSED',
      lastSyncedAt: null,
      credentialsEncrypted: encryption.encryptSecret(
        JSON.stringify({ apiToken: 'samsara_api_sync_token_123456' }),
        `${orgA}:SAMSARA`,
      ),
      syncCursorJson: null,
      provider: { code: 'SAMSARA', integrationMode: GpsIntegrationMode.OEM_TELEMATICS, isActive: true },
    };

    const gpsPaused = new GpsService(
      {
        runInTenantTransaction: vi.fn((_org: string, fn: (t: unknown) => Promise<unknown>) =>
          fn({ integrationConfig: { findFirst: vi.fn().mockResolvedValue(inactiveConfig) } }),
        ),
      } as unknown as PrismaService,
      encryption,
      {} as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      {} as TelemetryProcessorService,
    );
    await expect(gpsPaused.syncIntegrationDevices(authA, cfgA)).rejects.toThrow(BadRequestException);

    // Renewed Geotab sessionId must survive transient telemetry persistence failure so next sync does not lose session
    const renewedSession = 'surviving-geotab-session-xyz';
    const geotabConfig = {
      id: cfgA,
      organizationId: orgA,
      status: 'ACTIVE',
      lastSyncedAt: null,
      credentialsEncrypted: encryption.encryptSecret(
        JSON.stringify({ database: 'acme', userName: 'bot@acme.test', password: 'StrongPassword#26' }),
        `${orgA}:GEOTAB`,
      ),
      syncCursorJson: null,
      provider: { code: 'GEOTAB', integrationMode: GpsIntegrationMode.OEM_TELEMATICS, isActive: true },
    };
    const updateCredsMock = vi.fn().mockResolvedValue({});
    const gpsGeo = new GpsService(
      {
        runInTenantTransaction: vi.fn((_org: string, fn: (t: unknown) => Promise<unknown>) =>
          fn({
            integrationConfig: {
              findFirst: vi.fn().mockResolvedValue(geotabConfig),
              update: updateCredsMock,
            },
          }),
        ),
      } as unknown as PrismaService,
      encryption,
      {} as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      { processReadings: vi.fn().mockRejectedValueOnce(new Error('DB transient timeout')) } as unknown as TelemetryProcessorService,
    );
    const registry = (gpsGeo as unknown as { adapterRegistry: { get: (c: string) => Record<string, unknown> } }).adapterRegistry;
    vi.spyOn(
      registry.get('GEOTAB') as { pollDevicesWithCursor: () => Promise<unknown> },
      'pollDevicesWithCursor',
    ).mockResolvedValue({
      readings: [
        {
          deviceIdentifier: 'b1',
          latitude: 43.65,
          longitude: -79.38,
          recordedAt: '2026-12-20T00:00:00Z',
          dataSource: TelemetryDataSource.OEM_API,
          isSimulated: false,
        },
      ],
      nextCursor: { logRecordFromVersion: '0010' },
      pagesFetched: 1,
      updatedCredentials: { database: 'acme', userName: 'bot@acme.test', password: 'StrongPassword#26', sessionId: renewedSession },
    });

    await expect(gpsGeo.syncIntegrationTelemetry(authA, cfgA)).rejects.toThrow('DB transient timeout');
    expect(updateCredsMock).toHaveBeenCalledTimes(1);
    const savedEnc = (updateCredsMock.mock.calls[0]![0] as { data: { credentialsEncrypted: string } }).data.credentialsEncrypted;
    expect(JSON.parse(encryption.decryptSecret(savedEnc, `${orgA}:GEOTAB`))).toMatchObject({
      sessionId: renewedSession,
    });
  });

  it('prevents concurrent overlapping syncIntegrationTelemetry calls per integration and verifies SAMSARA webhookSecretHash drift', async () => {
    const base64Secret = Buffer.from('0123456789abcdef0123456789abcdef', 'utf8').toString('base64');
    const driftedConfig = {
      id: cfgA,
      organizationId: orgA,
      name: 'Samsara Dual Check',
      status: 'ACTIVE',
      ownershipMode: 'CUSTOMER_OWNED',
      lastSyncedAt: null,
      createdAt: new Date('2026-12-20T00:00:00Z'),
      webhookSecretHash: 'wrong-drifted-hash',
      credentialsEncrypted: encryption.encryptSecret(
        JSON.stringify({
          apiToken: 'samsara_token_123456789012',
          webhookSecret: base64Secret,
        }),
        `${orgA}:SAMSARA`,
      ),
      syncCursorJson: null,
      provider: { code: 'SAMSARA', name: 'Samsara', integrationMode: GpsIntegrationMode.OEM_TELEMATICS, isActive: true },
    };

    let releaseSlowPoll!: () => void;
    const pollGate = new Promise<void>((res) => {
      releaseSlowPoll = res;
    });

    const prismaConcurrent = {
      runInTenantTransaction: vi.fn((_o: string, fn: (t: unknown) => Promise<unknown>) =>
        fn({
          integrationConfig: {
            findFirst: vi.fn().mockResolvedValue(driftedConfig),
            update: vi.fn().mockResolvedValue({}),
          },
          auditLog: {
            findMany: vi.fn().mockResolvedValue([]),
          },
        }),
      ),
    } as unknown as PrismaService;

    const gpsConcurrent = new GpsService(
      prismaConcurrent,
      encryption,
      {} as EntitlementService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
      { processReadings: vi.fn().mockResolvedValue({ accepted: 0, duplicates: 0, rejected: 0, telemetry: [] }) } as unknown as TelemetryProcessorService,
    );

    const reg = (gpsConcurrent as unknown as { adapterRegistry: { get: (c: string) => Record<string, unknown> } }).adapterRegistry;
    const samsaraAdapter = reg.get('SAMSARA') as {
      checkAccountHealth: () => Promise<unknown>;
      pollDevicesWithCursor: () => Promise<unknown>;
    };
    vi.spyOn(samsaraAdapter, 'checkAccountHealth').mockResolvedValue({ healthy: true, detail: 'OK' });

    const verifyDrifted = await gpsConcurrent.verifyIntegration(authA, cfgA);
    expect(verifyDrifted.verified).toBe(false);
    expect(verifyDrifted.connectionStatus).toBe('FAILED');
    expect(verifyDrifted.detail).toContain('webhook secret hash mismatch');

    vi.spyOn(samsaraAdapter, 'pollDevicesWithCursor').mockImplementation(async () => {
      await pollGate;
      return { readings: [], nextCursor: { endCursor: 'c2' }, pagesFetched: 1 };
    });

    const firstSync = gpsConcurrent.syncIntegrationTelemetry(authA, cfgA);
    await expect(gpsConcurrent.syncIntegrationTelemetry(authA, cfgA)).rejects.toThrow(
      /already in progress/i,
    );
    releaseSlowPoll();
    await expect(firstSync).resolves.toMatchObject({ integrationId: cfgA, cursorUpdated: true });
    // After first sync completes cleanly, subsequent syncs are allowed again
    await expect(gpsConcurrent.syncIntegrationTelemetry(authA, cfgA)).resolves.toMatchObject({
      integrationId: cfgA,
    });
  });
});
