import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  ValidationPipe,
} from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { MembershipStatus, OrganizationStatus, UserStatus } from '@prisma/client';
import {
  AuthContext,
  GpsIntegrationMode,
  HardwareOwnershipMode,
  IngestProtocol,
  PermissionCode,
  Role,
  getPermissionsForRole,
} from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { getSecurityConfig } from '../../src/common/config/security.config';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { GpsController } from '../../src/gps/gps.controller';
import { GpsService } from '../../src/gps/gps.service';
import { SpatialQueryService } from '../../src/gps/spatial-query.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { JwtAuthGuard } from '../../src/security/guards/jwt-auth.guard';
import { PermissionsGuard } from '../../src/security/guards/permissions.guard';
import { TenantContextGuard } from '../../src/security/guards/tenant-context.guard';

describe('D-08 Provider-Driven GPS Integration Onboarding Security & API', () => {
  const orgA = '11111111-1111-4111-8111-111111111111';
  const orgB = '22222222-2222-4222-8222-222222222222';
  const userA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const cfgId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const encryptionService = new EncryptionService(
    Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'),
  );

  function createAuth(role: Role, orgId = orgA): AuthContext {
    const permissions =
      role === Role.ORG_ADMIN || role === Role.ORG_OWNER
        ? [PermissionCode.INTEGRATIONS_READ, PermissionCode.INTEGRATIONS_MANAGE]
        : role === Role.FLEET_MANAGER
          ? [PermissionCode.INTEGRATIONS_READ]
          : [];
    return {
      userId: userA,
      email: 'ops@fleetos.test',
      organizationId: orgId,
      role,
      permissions,
      isPlatformSuperAdmin: false,
      sessionId: 'sess-1',
    };
  }

  function createHarness() {
    const storedConfigs = new Map<
      string,
      {
        id: string;
        organizationId: string;
        providerId: string;
        name: string;
        ownershipMode: HardwareOwnershipMode;
        credentialsEncrypted: string;
        webhookSecretHash: string | null;
        status: string;
        lastSyncedAt: Date | null;
        createdAt: Date;
        provider: {
          id: string;
          code: string;
          name: string;
          integrationMode: GpsIntegrationMode;
          isActive: boolean;
        };
      }
    >();
    const auditEntries: Array<Record<string, unknown>> = [];

    const providers = [
      {
        id: 'p-sim',
        code: 'SIMULATOR',
        name: 'FleetOS Development GPS Simulator',
        integrationMode: GpsIntegrationMode.SIMULATOR,
        requiresApproval: false,
        isActive: true,
      },
      {
        id: 'p-gen',
        code: 'GENERIC_WEBHOOK',
        name: 'Authorized Third-Party Telematics Webhook (HMAC-SHA256)',
        integrationMode: GpsIntegrationMode.GENERIC_WEBHOOK,
        requiresApproval: false,
        isActive: true,
      },
      {
        id: 'p-3p',
        code: 'THIRD_PARTY_WEBHOOK',
        name: 'Provider-Signed Webhook Adapter (x-webhook-signature + timestamp)',
        integrationMode: GpsIntegrationMode.THIRD_PARTY_HARDWARE,
        requiresApproval: false,
        isActive: true,
      },
      {
        id: 'p-samsara',
        code: 'SAMSARA',
        name: 'Samsara (Unverified Stage 2 Placeholder)',
        integrationMode: GpsIntegrationMode.OEM_TELEMATICS,
        requiresApproval: true,
        isActive: true,
      },
    ];

    const prisma = {
      gpsProvider: {
        findMany: vi.fn(async () => providers),
        findUnique: vi.fn(async ({ where }: { where: { code: string } }) =>
          providers.find((p) => p.code === where.code) ?? null,
        ),
      },
      runInTenantTransaction: vi.fn(
        async (
          tenantOrgId: string,
          fn: (tx: {
            integrationConfig: {
              findMany: (args: unknown) => Promise<unknown[]>;
              findFirst: (args: { where: { id: string; organizationId: string } }) => Promise<unknown>;
              create: (args: {
                data: {
                  organizationId: string;
                  providerId: string;
                  name: string;
                  ownershipMode: HardwareOwnershipMode;
                  credentialsEncrypted: string;
                  webhookSecretHash: string | null;
                };
              }) => Promise<unknown>;
              update: (args: {
                where: { id: string };
                data: { credentialsEncrypted: string; webhookSecretHash: string | null };
              }) => Promise<unknown>;
            };
            auditLog: {
              findMany: (args: {
                where: { organizationId: string; resourceId?: string | { in: string[] } };
              }) => Promise<unknown[]>;
            };
          }) => Promise<unknown>,
        ) =>
          fn({
            integrationConfig: {
              findMany: async () =>
                Array.from(storedConfigs.values()).filter(
                  (c) => c.organizationId === tenantOrgId,
                ),
              findFirst: async ({ where }) => {
                const row = storedConfigs.get(where.id);
                if (!row || row.organizationId !== tenantOrgId || row.organizationId !== where.organizationId) {
                  return null;
                }
                return row;
              },
              create: async ({ data }) => {
                const provider = providers.find((p) => p.id === data.providerId)!;
                const rowId =
                  provider.code === 'THIRD_PARTY_WEBHOOK'
                    ? cfgId
                    : provider.code === 'GENERIC_WEBHOOK'
                      ? 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
                      : `cfg-${storedConfigs.size + 1}`;
                const row = {
                  id: rowId,
                  organizationId: data.organizationId,
                  providerId: data.providerId,
                  name: data.name,
                  ownershipMode: data.ownershipMode,
                  credentialsEncrypted: data.credentialsEncrypted,
                  webhookSecretHash: data.webhookSecretHash,
                  status: 'ACTIVE',
                  lastSyncedAt: null,
                  createdAt: new Date('2026-12-11T10:00:00Z'),
                  provider,
                };
                storedConfigs.set(row.id, row);
                return row;
              },
              update: async ({ where, data }) => {
                const current = storedConfigs.get(where.id)!;
                const next = {
                  ...current,
                  credentialsEncrypted: data.credentialsEncrypted,
                  webhookSecretHash: data.webhookSecretHash,
                };
                storedConfigs.set(where.id, next);
                return next;
              },
            },
            auditLog: {
              findMany: async ({ where }) =>
                auditEntries.filter((entry) => entry['organizationId'] === where.organizationId),
            },
          }),
      ),
    } as unknown as PrismaService;

    const auditService = {
      record: vi.fn(async (entry: Record<string, unknown>) => {
        auditEntries.push({
          ...entry,
          createdAt: new Date('2026-12-11T10:05:00Z'),
          metadataJson: entry['metadata'],
        });
      }),
    } as unknown as AuditService;

    const gpsService = new GpsService(
      prisma,
      encryptionService,
      {} as EntitlementService,
      auditService,
      {} as TelemetryProcessorService,
    );

    return { gpsService, storedConfigs, auditEntries };
  }

  it('publishes metadata schemas & capabilities in listProviders and blocks unimplemented providers', async () => {
    const { gpsService } = createHarness();
    const catalog = await gpsService.listProviders();

    const thirdParty = catalog.find((p) => p.code === 'THIRD_PARTY_WEBHOOK');
    expect(thirdParty).toMatchObject({
      isSupported: true,
      supportsWebhook: true,
      supportsPolling: false,
      supportedProtocols: [IngestProtocol.WEBHOOK],
      credentialFields: [expect.objectContaining({ key: 'webhookSecret', type: 'secret', minLength: 16 })],
      webhookSpec: expect.objectContaining({ signatureHeader: 'x-webhook-signature' }),
    });

    const simulator = catalog.find((p) => p.code === 'SIMULATOR');
    expect(simulator).toMatchObject({
      isSupported: true,
      supportsWebhook: false,
      supportedProtocols: [IngestProtocol.SIMULATOR],
      credentialFields: [],
    });

    const samsara = catalog.find((p) => p.code === 'SAMSARA');
    expect(samsara).toMatchObject({
      isSupported: true,
      supportsWebhook: true,
      supportsPolling: true,
      hardwareVerificationStatus: 'IMPLEMENTED_UNVERIFIED_LIVE',
    });
    expect(samsara?.credentialFields?.map((f) => f.key)).toEqual([
      'apiToken',
      'webhookSecret',
      'baseUrl',
    ]);
  });

  it('configures SIMULATOR, GENERIC_WEBHOOK & THIRD_PARTY_WEBHOOK cleanly, encrypts trimmed secrets with org+provider AAD, and redacts secrets', async () => {
    const { gpsService, storedConfigs, auditEntries } = createHarness();
    const auth = createAuth(Role.ORG_ADMIN, orgA);
    const rawSecret = 'third-party-strong-secret-2026';

    const simClean = await gpsService.createIntegration(auth, {
      providerCode: 'SIMULATOR',
      name: 'Dev Simulator Clean',
      ownershipMode: HardwareOwnershipMode.FLEETOS_MANAGED,
      credentials: {},
    });
    expect(simClean.connectionStatus).toBe('SIMULATOR_DEV');

    const simLegacy = await gpsService.createIntegration(auth, {
      providerCode: 'SIMULATOR',
      name: 'Dev Simulator Legacy Payload',
      ownershipMode: HardwareOwnershipMode.FLEETOS_MANAGED,
      credentials: { mode: 'dev_simulator' },
    });
    expect(simLegacy.connectionStatus).toBe('SIMULATOR_DEV');

    const genericSecret = 'generic-fleetos-secret-2026-xyz';
    const createdGeneric = await gpsService.createIntegration(auth, {
      providerCode: 'GENERIC_WEBHOOK',
      name: 'Generic Fleet Webhook',
      ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
      credentials: { webhookSecret: ` ${genericSecret} ` },
    });
    expect(createdGeneric.providerCode).toBe('GENERIC_WEBHOOK');
    expect(createdGeneric.connectionStatus).toBe('SAVED_UNVERIFIED');
    expect(JSON.stringify(createdGeneric)).not.toContain(genericSecret);

    const genericRow = storedConfigs.get('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')!;
    expect(
      JSON.parse(
        encryptionService.decryptSecret(
          genericRow.credentialsEncrypted,
          `${orgA}:GENERIC_WEBHOOK`,
        ),
      ),
    ).toEqual({ webhookSecret: genericSecret });
    expect(genericRow.webhookSecretHash).toBe(encryptionService.hashOpaqueToken(genericSecret));

    const created = await gpsService.createIntegration(auth, {
      providerCode: 'THIRD_PARTY_WEBHOOK',
      name: 'Partner Webhook',
      ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
      credentials: { webhookSecret: `  ${rawSecret}  ` },
    });

    expect(created.providerCode).toBe('THIRD_PARTY_WEBHOOK');
    expect(created.connectionStatus).toBe('SAVED_UNVERIFIED');
    expect(created.webhookIngestPath).toBe(`/api/v1/gps/webhooks/${cfgId}`);
    expect(JSON.stringify(created)).not.toContain(rawSecret);

    const row = storedConfigs.get(cfgId)!;
    const decrypted = JSON.parse(
      encryptionService.decryptSecret(row.credentialsEncrypted, `${orgA}:THIRD_PARTY_WEBHOOK`),
    ) as Record<string, string>;
    expect(decrypted).toEqual({ webhookSecret: rawSecret });
    expect(row.webhookSecretHash).toBe(encryptionService.hashOpaqueToken(rawSecret));

    // Wrong tenant AAD decryption fails cleanly
    expect(() =>
      encryptionService.decryptSecret(row.credentialsEncrypted, `${orgB}:THIRD_PARTY_WEBHOOK`),
    ).toThrow();

    // Listed configurations return all 4 tenant configs and never expose plaintext credentials or hashes
    const listed = await gpsService.listIntegrations(auth);
    expect(listed).toHaveLength(4);
    expect(listed.find((c) => c.id === cfgId)?.connectionStatus).toBe('SAVED_UNVERIFIED');
    expect(
      listed.find((c) => c.id === 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')?.connectionStatus,
    ).toBe('SAVED_UNVERIFIED');
    expect(listed.filter((c) => c.connectionStatus === 'SIMULATOR_DEV')).toHaveLength(2);
    expect(JSON.stringify(listed)).not.toContain(rawSecret);
    expect(JSON.stringify(listed)).not.toContain(genericSecret);
    expect(JSON.stringify(auditEntries)).not.toContain(rawSecret);
    expect(JSON.stringify(auditEntries)).not.toContain(genericSecret);
  });

  it('rejects missing/short webhook secrets, simulator credentials on non-simulator providers, unexpected keys, and unsupported providers', async () => {
    const { gpsService } = createHarness();
    const auth = createAuth(Role.ORG_ADMIN, orgA);

    await expect(
      gpsService.createIntegration(auth, {
        providerCode: 'THIRD_PARTY_WEBHOOK',
        name: 'Missing Secret Third Party',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        credentials: {},
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      gpsService.createIntegration(auth, {
        providerCode: 'GENERIC_WEBHOOK',
        name: 'Missing Secret Generic',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        credentials: {},
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      gpsService.createIntegration(auth, {
        providerCode: 'THIRD_PARTY_WEBHOOK',
        name: 'Short Third Party Secret',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        credentials: { webhookSecret: 'short-3p' },
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      gpsService.createIntegration(auth, {
        providerCode: 'THIRD_PARTY_WEBHOOK',
        name: 'Bad Dev Mode Payload',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        credentials: { mode: 'dev_simulator' },
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      gpsService.createIntegration(auth, {
        providerCode: 'GENERIC_WEBHOOK',
        name: 'Short Secret',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        credentials: { webhookSecret: '     short     ' },
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      gpsService.createIntegration(auth, {
        providerCode: 'GENERIC_WEBHOOK',
        name: 'Extra Unexpected Key',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        credentials: { webhookSecret: 'valid-webhook-secret-key-2026', apiToken: 'extra' },
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      gpsService.createIntegration(auth, {
        providerCode: 'SIMULATOR',
        name: 'Polluted Simulator Key',
        ownershipMode: HardwareOwnershipMode.FLEETOS_MANAGED,
        credentials: { webhookSecret: 'should-not-be-here' },
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      gpsService.createIntegration(auth, {
        providerCode: 'SAMSARA',
        name: 'Short Samsara Token',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        credentials: { apiToken: 'fake' },
      }),
    ).rejects.toThrow(BadRequestException);

    const samsaraToken = 'samsara_api_onboarding_token_2026';
    const createdSamsara = await gpsService.createIntegration(auth, {
      providerCode: 'SAMSARA',
      name: 'Samsara Stage 2 Sandbox',
      ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
      credentials: { apiToken: samsaraToken },
    });
    expect(createdSamsara.connectionStatus).toBe('SAVED_UNVERIFIED');
    expect(createdSamsara.hardwareVerificationStatus).toBe('IMPLEMENTED_UNVERIFIED_LIVE');
    expect(JSON.stringify(createdSamsara)).not.toContain(samsaraToken);

    await expect(
      gpsService.createIntegration(auth, {
        providerCode: 'UNKNOWN_VENDOR',
        name: 'Unknown Vendor',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        credentials: {},
      }),
    ).rejects.toThrow(BadRequestException);

    // Production simulator gate: SIMULATOR must not masquerade as production integration when disabled
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSimFlag = process.env.ENABLE_GPS_SIMULATOR;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.ENABLE_GPS_SIMULATOR;
      const prodCatalog = await gpsService.listProviders();
      const prodSim = prodCatalog.find((p) => p.code === 'SIMULATOR');
      expect(prodSim?.isSupported).toBe(false);
      await expect(
        gpsService.createIntegration(auth, {
          providerCode: 'SIMULATOR',
          name: 'Blocked Prod Sim',
          ownershipMode: HardwareOwnershipMode.FLEETOS_MANAGED,
          credentials: {},
        }),
      ).rejects.toThrow(ForbiddenException);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevSimFlag !== undefined) {
        process.env.ENABLE_GPS_SIMULATOR = prevSimFlag;
      } else {
        delete process.env.ENABLE_GPS_SIMULATOR;
      }
    }
  });

  it('distinguishes SAVED_UNVERIFIED, VERIFIED, FAILED, and rotated reset without faking live connectivity, and isolates tenants', async () => {
    const { gpsService, storedConfigs, auditEntries } = createHarness();
    const authA = createAuth(Role.ORG_ADMIN, orgA);
    const authB = createAuth(Role.ORG_ADMIN, orgB);

    await gpsService.createIntegration(authA, {
      providerCode: 'THIRD_PARTY_WEBHOOK',
      name: 'Org A Feed',
      ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
      credentials: { webhookSecret: 'org-a-webhook-secret-12345' },
    });

    // Cross-tenant verify and credential rotation MUST be denied (NotFound under tenant TX)
    await expect(gpsService.verifyIntegration(authB, cfgId)).rejects.toThrow(NotFoundException);
    await expect(
      gpsService.updateIntegrationCredentials(authB, cfgId, {
        credentials: { webhookSecret: 'attacker-rotated-secret-123' },
      }),
    ).rejects.toThrow(NotFoundException);

    // Before live webhook telemetry -> SAVED_UNVERIFIED (verified=false)
    const initialVerify = await gpsService.verifyIntegration(authA, cfgId);
    expect(initialVerify.connectionStatus).toBe('SAVED_UNVERIFIED');
    expect(initialVerify.verified).toBe(false);

    // Simulated webhook auth failure newer than config -> FAILED
    auditEntries.push({
      organizationId: orgA,
      resourceType: 'IntegrationConfig',
      resourceId: cfgId,
      action: 'GPS_WEBHOOK_AUTH_FAILED',
      createdAt: new Date('2026-12-11T10:10:00Z'),
      metadataJson: { reason: 'Invalid webhook HMAC signature.' },
    });
    const failedVerify = await gpsService.verifyIntegration(authA, cfgId);
    expect(failedVerify.connectionStatus).toBe('FAILED');
    expect(failedVerify.verified).toBe(false);
    expect(failedVerify.detail).toContain('Invalid webhook HMAC signature');

    // Genuine synced telemetry timestamp -> VERIFIED (verified=true)
    storedConfigs.get(cfgId)!.lastSyncedAt = new Date('2026-12-11T10:20:00Z');
    const verifiedRes = await gpsService.verifyIntegration(authA, cfgId);
    expect(verifiedRes.connectionStatus).toBe('VERIFIED');
    expect(verifiedRes.verified).toBe(true);

    // Rotating secret resets verified status back to SAVED_UNVERIFIED cleanly until new delivery
    const rotated = await gpsService.updateIntegrationCredentials(authA, cfgId, {
      credentials: { webhookSecret: 'rotated-org-a-webhook-secret-999' },
    });
    expect(rotated.connectionStatus).toBe('SAVED_UNVERIFIED');
    expect(JSON.stringify(rotated)).not.toContain('rotated-org-a-webhook-secret-999');

    // Legacy pre-D-08 row hashed with untrimmed whitespace must still pass verifyIntegration
    const legacyUntrimmed = '  legacy-webhook-secret-2026  ';
    const legacyRow = storedConfigs.get(cfgId)!;
    legacyRow.credentialsEncrypted = encryptionService.encryptSecret(
      JSON.stringify({ webhookSecret: legacyUntrimmed }),
      `${orgA}:THIRD_PARTY_WEBHOOK`,
    );
    legacyRow.webhookSecretHash = encryptionService.hashOpaqueToken(legacyUntrimmed);
    legacyRow.lastSyncedAt = new Date('2026-12-12T10:25:00Z');
    const legacyVerify = await gpsService.verifyIntegration(authA, cfgId);
    expect(legacyVerify.connectionStatus).toBe('VERIFIED');
    expect(legacyVerify.verified).toBe(true);
  });

  it('enforces JwtAuthGuard, TenantContextGuard, and PermissionsGuard across roles & cross-tenant header attempts', async () => {
    const { gpsService } = createHarness();
    const jwtService = new JwtService();
    let currentRole = Role.VIEWER;

    const guardPrisma = {
      verifyAccessSessionById: vi.fn(async (sid: string, uid: string) => ({
        id: sid,
        userId: uid,
        activeOrganizationId: orgA,
        expiresAt: new Date(Date.now() + 60_000),
        revokedAt: null,
        user: {
          id: uid,
          email: 'ops@fleetos.test',
          status: UserStatus.ACTIVE,
          isPlatformSuperAdmin: false,
        },
      })),
      runInTenantTransaction: vi.fn(async (tenantOrgId: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          organizationMembership: {
            findUnique: async () => ({
              status: MembershipStatus.ACTIVE,
              organization: { id: tenantOrgId, status: OrganizationStatus.ACTIVE },
              role: {
                code: currentRole,
                permissions: getPermissionsForRole(currentRole).map((code) => ({
                  permission: { code },
                })),
              },
            }),
          },
        }),
      ),
    } as unknown as PrismaService;

    const auditServiceMock = { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService;
    const reflector = new Reflector();
    const moduleRef = await Test.createTestingModule({
      controllers: [GpsController],
      providers: [
        { provide: GpsService, useValue: gpsService },
        { provide: SpatialQueryService, useValue: {} },
        {
          provide: APP_GUARD,
          useValue: new JwtAuthGuard(reflector, jwtService, guardPrisma),
        },
        {
          provide: APP_GUARD,
          useValue: new TenantContextGuard(reflector, guardPrisma, auditServiceMock),
        },
        {
          provide: APP_GUARD,
          useValue: new PermissionsGuard(reflector),
        },
      ],
    }).compile();

    const app = moduleRef.createNestApplication();
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(
      new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }),
    );
    await app.init();
    await app.listen(0);

    try {
      const server = app.getHttpServer() as { address(): { port: number } };
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const token = await jwtService.signAsync(
        {
          sub: userA,
          sid: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
          orgId: orgA,
          email: 'ops@fleetos.test',
          isSuperAdmin: false,
          tokenType: 'access',
        },
        { secret: getSecurityConfig().jwtAccessSecret, expiresIn: 300 },
      );

      // Unauthenticated request denied 401
      const anonRes = await fetch(`${baseUrl}/api/v1/gps/integrations`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          providerCode: 'THIRD_PARTY_WEBHOOK',
          name: 'Anon',
          ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
          credentials: { webhookSecret: 'valid-secret-key-123456' },
        }),
      });
      expect(anonRes.status).toBe(401);

      // Cross-tenant x-organization-id attempt denied 403 TENANT_ISOLATION_VIOLATION
      currentRole = Role.ORG_ADMIN;
      const crossOrgAttempt = await fetch(`${baseUrl}/api/v1/gps/integrations`, {
        method: 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          'x-organization-id': orgB,
        },
      });
      expect(crossOrgAttempt.status).toBe(403);

      // FLEET_MANAGER has INTEGRATIONS_READ only -> GET 200, mutations/verify 403
      currentRole = Role.FLEET_MANAGER;
      const managerReadProviders = await fetch(`${baseUrl}/api/v1/gps/providers`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(managerReadProviders.status).toBe(200);

      const managerPost = await fetch(`${baseUrl}/api/v1/gps/integrations`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          providerCode: 'THIRD_PARTY_WEBHOOK',
          name: 'Manager ReadOnly Denied',
          ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
          credentials: { webhookSecret: 'valid-secret-key-123456' },
        }),
      });
      expect(managerPost.status).toBe(403);

      const managerVerify = await fetch(`${baseUrl}/api/v1/gps/integrations/${cfgId}/verify`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(managerVerify.status).toBe(403);

      // VIEWER & DRIVER lack INTEGRATIONS_READ (403)
      currentRole = Role.DRIVER;
      const driverProviders = await fetch(`${baseUrl}/api/v1/gps/providers`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(driverProviders.status).toBe(403);

      // ORG_ADMIN has INTEGRATIONS_MANAGE -> ParseUUIDPipe + create + verify succeed cleanly
      currentRole = Role.ORG_ADMIN;
      const badUuidVerify = await fetch(`${baseUrl}/api/v1/gps/integrations/not-a-uuid/verify`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(badUuidVerify.status).toBe(400);

      const adminCreate = await fetch(`${baseUrl}/api/v1/gps/integrations`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          providerCode: 'THIRD_PARTY_WEBHOOK',
          name: 'HTTP Guard Integration',
          ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
          credentials: { webhookSecret: 'http-valid-secret-2026-xyz' },
        }),
      });
      expect(adminCreate.status).toBe(201);
      const createdBody = (await adminCreate.json()) as { connectionStatus?: string };
      expect(createdBody.connectionStatus).toBe('SAVED_UNVERIFIED');
      expect(JSON.stringify(createdBody)).not.toContain('http-valid-secret-2026-xyz');
    } finally {
      await app.close();
    }
  });

  it('onboards GEOTAB with org+provider AAD encryption, rejects missing auth, and redacts password & sessionId', async () => {
    const geotabProvider = {
      id: 'p-geotab',
      code: 'GEOTAB',
      name: 'MyGeotab JSON-RPC API',
      integrationMode: GpsIntegrationMode.OEM_TELEMATICS,
      requiresApproval: true,
      isActive: true,
    };
    let savedEncrypted = '';
    const auditCalls: unknown[] = [];
    const geotabGps = new GpsService(
      {
        gpsProvider: { findUnique: vi.fn().mockResolvedValue(geotabProvider) },
        runInTenantTransaction: vi.fn(async (_org: string, fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            integrationConfig: {
              create: vi.fn(async ({ data }: { data: { credentialsEncrypted: string } }) => {
                savedEncrypted = data.credentialsEncrypted;
                return {
                  id: 'cfg-geotab-1',
                  organizationId: orgA,
                  providerId: geotabProvider.id,
                  name: 'Geotab Sandbox',
                  ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
                  credentialsEncrypted: data.credentialsEncrypted,
                  webhookSecretHash: null,
                  status: 'ACTIVE',
                  lastSyncedAt: null,
                  createdAt: new Date('2026-12-20T00:00:00Z'),
                  provider: geotabProvider,
                };
              }),
            },
          }),
        ),
      } as unknown as PrismaService,
      encryptionService,
      {} as EntitlementService,
      { record: vi.fn(async (e: unknown) => auditCalls.push(e)) } as unknown as AuditService,
      {} as TelemetryProcessorService,
    );

    const auth = createAuth(Role.ORG_ADMIN, orgA);
    await expect(
      geotabGps.createIntegration(auth, {
        providerCode: 'GEOTAB',
        name: 'Missing Geotab Auth',
        ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
        credentials: { database: 'acme', userName: 'bot@acme.test' },
      }),
    ).rejects.toThrow(BadRequestException);

    const password = 'GeotabOnboardingSecret#2026';
    const created = await geotabGps.createIntegration(auth, {
      providerCode: 'GEOTAB',
      name: 'Geotab Sandbox',
      ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
      credentials: { database: 'acme', userName: 'bot@acme.test', password },
    });
    expect(created.connectionStatus).toBe('SAVED_UNVERIFIED');
    expect(created.hardwareVerificationStatus).toBe('IMPLEMENTED_UNVERIFIED_LIVE');
    expect(JSON.stringify(created)).not.toContain(password);
    expect(JSON.stringify(auditCalls)).not.toContain(password);
    expect(JSON.parse(encryptionService.decryptSecret(savedEncrypted, `${orgA}:GEOTAB`))).toEqual({
      database: 'acme',
      userName: 'bot@acme.test',
      password,
    });
    expect(() => encryptionService.decryptSecret(savedEncrypted, `${orgB}:GEOTAB`)).toThrow();
  });

  it('verifies polling SAMSARA integration via checkAccountHealth, persists VERIFIED across listIntegrations, and resets on rotation', async () => {
    const samsaraProvider = {
      id: 'p-samsara',
      code: 'SAMSARA',
      name: 'Samsara Telematics API',
      integrationMode: GpsIntegrationMode.OEM_TELEMATICS,
      requiresApproval: true,
      isActive: true,
    };
    const token = 'samsara_api_onboarding_health_2026';
    const row = {
      id: 'cfg-samsara-1',
      organizationId: orgA,
      providerId: samsaraProvider.id,
      name: 'Samsara Live Check',
      ownershipMode: HardwareOwnershipMode.CUSTOMER_OWNED,
      credentialsEncrypted: encryptionService.encryptSecret(
        JSON.stringify({ apiToken: token }),
        `${orgA}:SAMSARA`,
      ),
      webhookSecretHash: null,
      status: 'ACTIVE',
      lastSyncedAt: null,
      createdAt: new Date('2026-12-20T00:00:00Z'),
      provider: samsaraProvider,
      _count: { devices: 0 },
    };
    const audits: Array<{
      organizationId: string;
      resourceId?: string | null;
      action: string;
      createdAt: Date;
      metadataJson?: unknown;
    }> = [];
    let tick = 1000;

    const gps = new GpsService(
      {
        runInTenantTransaction: vi.fn(async (_org: string, fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            integrationConfig: {
              findFirst: vi.fn().mockResolvedValue(row),
              findMany: vi.fn().mockResolvedValue([row]),
              update: vi.fn(async ({ data }: { data: { credentialsEncrypted?: string } }) => {
                if (data.credentialsEncrypted) {
                  row.credentialsEncrypted = data.credentialsEncrypted;
                }
                return row;
              }),
            },
            auditLog: {
              findMany: vi.fn(async () =>
                [...audits].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
              ),
            },
          }),
        ),
      } as unknown as PrismaService,
      encryptionService,
      {} as EntitlementService,
      {
        record: vi.fn(async (entry: { organizationId: string; resourceId?: string; action: string; metadata?: unknown }) => {
          audits.push({
            organizationId: entry.organizationId,
            resourceId: entry.resourceId ?? null,
            action: entry.action,
            createdAt: new Date(Date.now() + (tick += 1000)),
            metadataJson: entry.metadata,
          });
        }),
      } as unknown as AuditService,
      {} as TelemetryProcessorService,
    );

    const registry = (gps as unknown as { adapterRegistry: { get: (code: string) => Record<string, unknown> } }).adapterRegistry;
    const healthSpy = vi
      .spyOn(
        registry.get('SAMSARA') as { checkAccountHealth: () => Promise<unknown> },
        'checkAccountHealth',
      )
      .mockResolvedValue({
        healthy: true,
        detail: 'Samsara REST API reachable cleanly.',
      });

    const auth = createAuth(Role.ORG_ADMIN, orgA);
    const verifyRes = await gps.verifyIntegration(auth, row.id);
    expect(healthSpy).toHaveBeenCalledTimes(1);
    expect(verifyRes.verified).toBe(true);
    expect(verifyRes.connectionStatus).toBe('VERIFIED');
    expect(verifyRes.detail).toContain('Samsara REST API reachable');

    const listedAfterVerify = await gps.listIntegrations(auth);
    expect(listedAfterVerify[0]?.connectionStatus).toBe('VERIFIED');

    const afterRotate = await gps.updateIntegrationCredentials(auth, row.id, {
      credentials: { apiToken: 'samsara_rotated_api_token_2026' },
    });
    expect(afterRotate.connectionStatus).toBe('SAVED_UNVERIFIED');
  });
});
