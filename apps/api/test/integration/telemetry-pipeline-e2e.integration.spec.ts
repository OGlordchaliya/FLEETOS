import { createHmac } from 'node:crypto';
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  DeviceConnectionStatus,
  OrganizationStatus,
  PrismaClient,
  RoleCode,
  UserStatus,
  VehicleStatus,
} from '@prisma/client';
import {
  type AuthContext,
  DeadLetterStatus,
  getPermissionsForRole,
  IngestProtocol,
  Role,
  TelemetryDataSource,
} from '@fleetos/shared-types';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { AlertsService } from '../../src/alerts/alerts.service';
import { AuditService } from '../../src/audit/audit.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { GeofencesService } from '../../src/geofences/geofences.service';
import { GpsService } from '../../src/gps/gps.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { TelemetryGateway } from '../../src/gps/telemetry.gateway';
import { PrismaService } from '../../src/prisma/prisma.service';
import { MaintenanceSweeperWorker } from '../../src/queues/maintenance-sweeper.worker';
import { RedisService } from '../../src/queues/redis.service';
import { TelemetryIngestWorker } from '../../src/queues/telemetry-ingest.worker';
import { TelemetryQueueService } from '../../src/queues/telemetry-queue.service';

const RUN_E2E_PIPELINE =
  process.env.RUN_DB_INTEGRATION_TESTS === 'true' &&
  process.env.RUN_REDIS_INTEGRATION_TESTS === 'true' &&
  Boolean(process.env.REDIS_URL?.trim());
const describePipeline = RUN_E2E_PIPELINE ? describe : describe.skip;

function buildDbUrl(envName: 'APP_DATABASE_URL' | 'AUTH_DATABASE_URL'): string {
  const base = process.env[envName]?.trim();
  if (!base) {
    throw new Error(`${envName} must be explicitly set when RUN_DB_INTEGRATION_TESTS=true.`);
  }
  return base;
}

describePipeline('Phase D Stage 1 Genuine End-to-End PostgreSQL + PostGIS + Redis Pipeline', () => {
  let adminPrisma: PrismaClient;
  let dualPrisma: PrismaService;
  let redisService: RedisService;
  let telemetryQueueService: TelemetryQueueService;
  let telemetryProcessor: TelemetryProcessorService;
  let gpsService: GpsService;
  let alertsService: AlertsService;
  let auditService: AuditService;

  const encryptionService = new EncryptionService(
    Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'),
  );
  const webhookSecret = 'e2e-stage1-webhook-secret-2026!';

  // Disjoint UUID namespace (e000.../e100.../e200...) so parallel integration files never collide
  const orgAId = 'e0000000-0000-4000-8000-000000000001';
  const orgBId = 'e0000000-0000-4000-8000-000000000002';
  const userAId = 'e1000000-0000-4000-8000-000000000001';
  const userBId = 'e1000000-0000-4000-8000-000000000002';
  const vehAId = 'e2000000-0000-4000-8000-000000000001';
  const vehBId = 'e2000000-0000-4000-8000-000000000002';
  const cfgAId = 'e3000000-0000-4000-8000-000000000001';
  const cfgBId = 'e3000000-0000-4000-8000-000000000002';
  const devAId = 'e4000000-0000-4000-8000-000000000001';
  const devBId = 'e4000000-0000-4000-8000-000000000002';

  const authA: AuthContext = {
    userId: userAId,
    sessionId: 'e5000000-0000-4000-8000-000000000001',
    organizationId: orgAId,
    email: 'e2e-admin-a@fleetos.local',
    role: Role.ORG_ADMIN,
    permissions: getPermissionsForRole(Role.ORG_ADMIN),
    isPlatformSuperAdmin: false,
  };

  const authB: AuthContext = {
    userId: userBId,
    sessionId: 'e5000000-0000-4000-8000-000000000002',
    organizationId: orgBId,
    email: 'e2e-admin-b@fleetos.local',
    role: Role.ORG_ADMIN,
    permissions: getPermissionsForRole(Role.ORG_ADMIN),
    isPlatformSuperAdmin: false,
  };

  const superAdminAuthA: AuthContext = {
    ...authA,
    role: Role.PLATFORM_SUPER_ADMIN,
    permissions: getPermissionsForRole(Role.PLATFORM_SUPER_ADMIN),
    isPlatformSuperAdmin: true,
  };

  async function cleanupE2E(): Promise<void> {
    const orgIds = [orgAId, orgBId];
    await adminPrisma.telemetryDeadLetter.deleteMany({ where: { organizationId: { in: orgIds } } });
    await adminPrisma.webhookReceipt.deleteMany({ where: { organizationId: { in: orgIds } } });
    await adminPrisma.telemetryEvent.deleteMany({ where: { organizationId: { in: orgIds } } });
    await adminPrisma.vehicleLocation.deleteMany({ where: { organizationId: { in: orgIds } } });
    await adminPrisma.alert.deleteMany({ where: { organizationId: { in: orgIds } } });
    await adminPrisma.gpsDevice.deleteMany({ where: { organizationId: { in: orgIds } } });
    await adminPrisma.integrationConfig.deleteMany({ where: { organizationId: { in: orgIds } } });
    await adminPrisma.vehicle.deleteMany({ where: { organizationId: { in: orgIds } } });
    await adminPrisma.auditLog.deleteMany({
      where: {
        OR: [{ organizationId: { in: orgIds } }, { actorUserId: { in: [userAId, userBId] } }],
      },
    });
    await adminPrisma.organization.deleteMany({
      where: { id: { in: orgIds } },
    });
    await adminPrisma.user.deleteMany({
      where: { id: { in: [userAId, userBId] } },
    });
  }

  beforeAll(async () => {
    const adminUrl = process.env.FLEETOS_ADMIN_DATABASE_URL?.trim();
    if (!adminUrl) {
      throw new Error('FLEETOS_ADMIN_DATABASE_URL must be set when RUN_DB_INTEGRATION_TESTS=true.');
    }

    adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });
    await adminPrisma.$connect();

    dualPrisma = new PrismaService(
      { datasources: { db: { url: buildDbUrl('APP_DATABASE_URL') } } },
      buildDbUrl('AUTH_DATABASE_URL'),
    );
    await dualPrisma.$connect();

    await cleanupE2E();

    const adminRole = await adminPrisma.role.upsert({
      where: { code: RoleCode.ORG_ADMIN },
      update: {},
      create: {
        code: RoleCode.ORG_ADMIN,
        name: 'Organization Admin',
        description: 'Organization Admin',
        isSystem: true,
      },
    });

    let provider = await adminPrisma.gpsProvider.findUnique({ where: { code: 'GENERIC_WEBHOOK' } });
    if (!provider) {
      provider = await adminPrisma.gpsProvider.create({
        data: { code: 'GENERIC_WEBHOOK', name: 'Generic Webhook', integrationMode: 'GENERIC_WEBHOOK' },
      });
    }

    await adminPrisma.user.createMany({
      data: [
        {
          id: userAId,
          email: 'e2e-admin-a@fleetos.local',
          passwordHash: 'hash',
          fullName: 'E2E Admin A',
          status: UserStatus.ACTIVE,
        },
        {
          id: userBId,
          email: 'e2e-admin-b@fleetos.local',
          passwordHash: 'hash',
          fullName: 'E2E Admin B',
          status: UserStatus.ACTIVE,
        },
      ],
    });

    await adminPrisma.organization.createMany({
      data: [
        {
          id: orgAId,
          name: 'E2E Logistics Alpha',
          slug: 'e2e-logistics-alpha',
          status: OrganizationStatus.ACTIVE,
        },
        {
          id: orgBId,
          name: 'E2E Logistics Beta',
          slug: 'e2e-logistics-beta',
          status: OrganizationStatus.ACTIVE,
        },
      ],
    });

    await adminPrisma.organizationMembership.createMany({
      data: [
        { organizationId: orgAId, userId: userAId, roleId: adminRole.id },
        { organizationId: orgBId, userId: userBId, roleId: adminRole.id },
      ],
    });

    await adminPrisma.vehicle.createMany({
      data: [
        {
          id: vehAId,
          organizationId: orgAId,
          registrationNumber: 'E2E-ALPHA-01',
          name: 'Alpha Truck 01',
          vehicleType: 'TRUCK',
          manufacturer: 'Tata',
          model: 'Prima',
          year: 2024,
          status: VehicleStatus.ACTIVE,
        },
        {
          id: vehBId,
          organizationId: orgBId,
          registrationNumber: 'E2E-BETA-01',
          name: 'Beta Truck 01',
          vehicleType: 'TRUCK',
          manufacturer: 'Ashok',
          model: 'AVTR',
          year: 2024,
          status: VehicleStatus.ACTIVE,
        },
      ],
    });

    await adminPrisma.integrationConfig.createMany({
      data: [
        {
          id: cfgAId,
          organizationId: orgAId,
          providerId: provider.id,
          name: 'Alpha E2E Webhook',
          credentialsEncrypted: encryptionService.encryptSecret(
            JSON.stringify({ webhookSecret }),
            `${orgAId}:GENERIC_WEBHOOK`,
          ),
        },
        {
          id: cfgBId,
          organizationId: orgBId,
          providerId: provider.id,
          name: 'Beta E2E Webhook',
          credentialsEncrypted: encryptionService.encryptSecret(
            JSON.stringify({ webhookSecret }),
            `${orgBId}:GENERIC_WEBHOOK`,
          ),
        },
      ],
    });

    await adminPrisma.gpsDevice.createMany({
      data: [
        {
          id: devAId,
          organizationId: orgAId,
          integrationConfigId: cfgAId,
          vehicleId: vehAId,
          deviceIdentifier: 'E2E-DEV-A1',
        },
        {
          id: devBId,
          organizationId: orgBId,
          integrationConfigId: cfgBId,
          vehicleId: vehBId,
          deviceIdentifier: 'E2E-DEV-B1',
        },
      ],
    });

    redisService = new RedisService({
      driver: 'bullmq',
      redisUrl: process.env.REDIS_URL!.trim(),
      concurrency: 2,
      offlineSweeperCron: '*/2 * * * *',
      webhookReceiptReaperCron: '*/15 * * * *',
      workersEnabled: true,
      queuePrefix: `fleetos-e2e-${Date.now()}`,
    });

    auditService = new AuditService(dualPrisma);
    alertsService = new AlertsService(dualPrisma, auditService);
    const geofencesService = new GeofencesService(dualPrisma, alertsService, auditService);
    const telemetryGateway = new TelemetryGateway(new JwtService(), dualPrisma);

    telemetryProcessor = new TelemetryProcessorService(
      dualPrisma,
      geofencesService,
      alertsService,
      telemetryGateway,
    );
    telemetryQueueService = new TelemetryQueueService(dualPrisma, auditService, redisService);
    gpsService = new GpsService(
      dualPrisma,
      encryptionService,
      new EntitlementService(dualPrisma),
      auditService,
      telemetryProcessor,
      telemetryQueueService,
    );
  });

  afterAll(async () => {
    await telemetryQueueService?.onModuleDestroy();
    await redisService?.onModuleDestroy();
    if (adminPrisma) {
      await cleanupE2E();
      await adminPrisma.$disconnect();
    }
    if (dualPrisma) {
      await dualPrisma.onModuleDestroy();
    }
  });

  it(
    'ingests webhook asynchronously through BullMQ + Worker -> PostgreSQL/PostGIS with strict tenant & role scoping',
    { timeout: 20_000 },
    async () => {
      const worker = new TelemetryIngestWorker(redisService, telemetryProcessor, telemetryQueueService);
      worker.onModuleInit();

      try {
        const now = new Date();
        const ts = String(Math.floor(now.getTime() / 1000));
        const recordedAt = new Date(now.getTime() - 15_000).toISOString();
        const body = Buffer.from(
          JSON.stringify({
            deviceIdentifier: 'E2E-DEV-A1',
            lat: 19.076,
            lng: 72.8777,
            speedKmh: 62,
            fuelLevelPct: 79.4,
            sensors: { coolantTempC: 84 },
            recordedAt,
          }),
          'utf8',
        );
        const signature = `sha256=${createHmac('sha256', webhookSecret).update(Buffer.concat([Buffer.from(`${ts}.`, 'utf8'), body])).digest('hex')}`;

        const webhookRes = await gpsService.ingestWebhook({
          integrationConfigId: cfgAId,
          rawBody: body,
          headers: {
            fleetosTimestamp: ts,
            fleetosSignature: signature,
            fleetosNonce: 'e2e-webhook-nonce-001',
          },
          now,
        });

        expect(webhookRes.queued).toBe(1);
        expect(webhookRes.jobId).toBeTruthy();

        const deadline = Date.now() + 12_000;
        let persistedEvents = 0;
        while (persistedEvents === 0 && Date.now() < deadline) {
          persistedEvents = await dualPrisma.runInTenantTransaction(orgAId, (tx) =>
            tx.telemetryEvent.count({ where: { deviceId: devAId } }),
          );
          if (persistedEvents === 0) {
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        expect(persistedEvents).toBe(1);

        // Verify PostGIS trigger populated geom and VehicleLocation committed under RLS
        const geomRows = await adminPrisma.$queryRaw<Array<{ has_geom: boolean }>>`
          SELECT geom IS NOT NULL AS has_geom
          FROM public.vehicle_locations
          WHERE vehicle_id = ${vehAId}::uuid
        `;
        expect(geomRows[0]?.has_geom).toBe(true);

        // Tenant B sees ZERO telemetry events for Tenant A under RLS
        const tenantBVisible = await dualPrisma.runInTenantTransaction(orgBId, (tx) =>
          tx.telemetryEvent.findMany({ where: { organizationId: orgAId } }),
        );
        expect(tenantBVisible).toHaveLength(0);

        // ST1-02: Tenant caller gets tenant-scoped status only; Super Admin gets global queue counters
        const tenantStatus = await gpsService.getQueueStatus(authA);
        expect(tenantStatus.scope).toBe('tenant');
        expect(tenantStatus.organizationId).toBe(orgAId);
        expect(tenantStatus.ingestCounts).toBeUndefined();
        expect(tenantStatus.dlqCounts).toBeUndefined();
        expect(tenantStatus.sweeperCounts).toBeUndefined();

        const superStatus = await gpsService.getQueueStatus(superAdminAuthA);
        expect(superStatus.scope).toBe('platform');
        expect(superStatus.ingestCounts).toBeDefined();
      } finally {
        await worker.onModuleDestroy();
      }
    },
  );

  it(
    'ST1-01: tolerates concurrent duplicate telemetry packets in real PostgreSQL without SQLSTATE 25P02 TX abort',
    { timeout: 15_000 },
    async () => {
      const tDup = new Date(Date.now() - 40_000).toISOString();
      const tNext = new Date(Date.now() - 30_000).toISOString();

      const batch = [
        {
          deviceIdentifier: 'E2E-DEV-A1',
          latitude: 19.08,
          longitude: 72.88,
          speedKmh: 44,
          recordedAt: tDup,
          dataSource: TelemetryDataSource.WEBHOOK,
          ingestProtocol: IngestProtocol.WEBHOOK,
          isSimulated: false,
        },
        {
          deviceIdentifier: 'E2E-DEV-A1',
          latitude: 19.081,
          longitude: 72.881,
          speedKmh: 46,
          recordedAt: tNext,
          dataSource: TelemetryDataSource.WEBHOOK,
          ingestProtocol: IngestProtocol.WEBHOOK,
          isSimulated: false,
        },
      ];

      // Concurrent invocations skip findUnique fast-path simultaneously and collide on (device_id, recorded_at)
      const [out1, out2] = await Promise.all([
        telemetryProcessor.processReadings(orgAId, cfgAId, batch),
        telemetryProcessor.processReadings(orgAId, cfgAId, batch),
      ]);

      expect(out1.accepted + out2.accepted).toBe(2);
      expect(out1.duplicates + out2.duplicates).toBe(2);
      expect(out1.rejected + out2.rejected).toBe(0);

      const stored = await dualPrisma.runInTenantTransaction(orgAId, (tx) =>
        tx.telemetryEvent.findMany({
          where: {
            deviceId: devAId,
            recordedAt: { in: [new Date(tDup), new Date(tNext)] },
          },
        }),
      );
      expect(stored).toHaveLength(2);
    },
  );

  it(
    'ST1-03/ST1-04/ST1-06: retries via BullMQ until exhaustion, drains DLQ on shutdown, rolls back on queue outage, and prevents concurrent duplicate replays',
    { timeout: 25_000 },
    async () => {
      const deadReadingTime = new Date(Date.now() - 50_000).toISOString();
      const jobPayload = {
        organizationId: orgAId,
        integrationConfigId: cfgAId,
        ingestProtocol: IngestProtocol.WEBHOOK,
        queuedAt: new Date().toISOString(),
        readings: [
          {
            deviceIdentifier: 'E2E-DEV-A1',
            latitude: 19.091,
            longitude: 72.891,
            speedKmh: 51,
            fuelLevelPct: 68.5,
            recordedAt: deadReadingTime,
            dataSource: TelemetryDataSource.WEBHOOK,
            isSimulated: false,
          },
        ],
      };

      // Isolated failing Postgres client so BullMQ performs real retry exhaustion (2 attempts)
      const failingDbPrisma = new PrismaService({
        datasources: {
          db: { url: 'postgresql://fleetos_app:badpw@127.0.0.1:1/fleetos_test?connect_timeout=1' },
        },
      });
      const failingProcessor = new TelemetryProcessorService(
        failingDbPrisma,
        new GeofencesService(dualPrisma, alertsService, auditService),
        alertsService,
        new TelemetryGateway(new JwtService(), dualPrisma),
      );
      const failingWorker = new TelemetryIngestWorker(
        redisService,
        failingProcessor,
        telemetryQueueService,
      );
      failingWorker.onModuleInit();

      let dlqId = '';
      try {
        await telemetryQueueService.enqueueTelemetryBatch(jobPayload, {
          attempts: 2,
          backoff: { type: 'fixed', delay: 50 },
        });

        const dlqDeadline = Date.now() + 12_000;
        while (Date.now() < dlqDeadline) {
          const rows = await gpsService.listDeadLetters(authA, DeadLetterStatus.PENDING);
          if (rows.some((r) => r.attemptsMade === 2)) {
            dlqId = rows.find((r) => r.attemptsMade === 2)!.id;
            break;
          }
          await new Promise((r) => setTimeout(r, 100));
        }

        // Verify graceful worker shutdown awaits any remaining DLQ recording cleanly
        await failingWorker.onModuleDestroy();
        expect(failingWorker.getPendingTerminalFailureCount()).toBe(0);
      } finally {
        await failingDbPrisma.onModuleDestroy().catch(() => undefined);
      }

      expect(dlqId).toBeTruthy();

      // Cross-tenant isolation: Tenant B cannot see or replay Tenant A's dead letter
      expect(await gpsService.listDeadLetters(authB)).toEqual([]);
      await expect(gpsService.replayDeadLetter(authB, dlqId)).rejects.toThrow(NotFoundException);

      // Queue outage during replay MUST roll back updateMany claim so status remains PENDING
      const downRedis = new RedisService({
        driver: 'bullmq',
        redisUrl: 'redis://127.0.0.1:6399/0',
        concurrency: 1,
        offlineSweeperCron: '*/2 * * * *',
        webhookReceiptReaperCron: '*/15 * * * *',
        workersEnabled: false,
      });
      const downQueueService = new TelemetryQueueService(dualPrisma, auditService, downRedis);
      const downGpsService = new GpsService(
        dualPrisma,
        encryptionService,
        new EntitlementService(dualPrisma),
        auditService,
        telemetryProcessor,
        downQueueService,
      );

      await expect(downGpsService.replayDeadLetter(authA, dlqId)).rejects.toThrow(
        ServiceUnavailableException,
      );
      await downQueueService.onModuleDestroy();
      await downRedis.onModuleDestroy();

      const afterOutage = await gpsService.listDeadLetters(authA, DeadLetterStatus.PENDING);
      expect(afterOutage.some((d) => d.id === dlqId && d.requeuedAt === null)).toBe(true);

      // Healthy worker + concurrent double-replay -> strictly 1 succeeds, 1 rejects, event lands in PostgreSQL
      const recoveryWorker = new TelemetryIngestWorker(
        redisService,
        telemetryProcessor,
        telemetryQueueService,
      );
      recoveryWorker.onModuleInit();

      try {
        const [rep1, rep2] = await Promise.allSettled([
          gpsService.replayDeadLetter(authA, dlqId),
          gpsService.replayDeadLetter(authA, dlqId),
        ]);
        const fulfilled = [rep1, rep2].filter((r) => r.status === 'fulfilled');
        const rejected = [rep1, rep2].filter((r) => r.status === 'rejected');
        expect(fulfilled).toHaveLength(1);
        expect(rejected).toHaveLength(1);
        if (rejected[0]?.status === 'rejected') {
          expect(rejected[0].reason).toBeInstanceOf(BadRequestException);
        }

        const ingestDeadline = Date.now() + 12_000;
        let replayedEvent = null;
        while (!replayedEvent && Date.now() < ingestDeadline) {
          replayedEvent = await dualPrisma.runInTenantTransaction(orgAId, (tx) =>
            tx.telemetryEvent.findFirst({
              where: { deviceId: devAId, recordedAt: new Date(deadReadingTime) },
            }),
          );
          if (!replayedEvent) {
            await new Promise((r) => setTimeout(r, 100));
          }
        }
        expect(replayedEvent).not.toBeNull();
        expect(replayedEvent?.fuelLevelPct).toBe(68.5);
      } finally {
        await recoveryWorker.onModuleDestroy();
      }
    },
  );

  it(
    'ST1-05: rolls back offline device transition when alert creation fails and succeeds atomically on retry',
    { timeout: 15_000 },
    async () => {
      const staleTime = new Date(Date.now() - 45 * 60_000);
      await adminPrisma.gpsDevice.update({
        where: { id: devBId },
        data: {
          connectionStatus: DeviceConnectionStatus.STALE,
          lastTelemetryAt: staleTime,
        },
      });

      const inlineRedis = new RedisService({
        driver: 'inline',
        redisUrl: null,
        concurrency: 1,
        offlineSweeperCron: '*/2 * * * *',
        webhookReceiptReaperCron: '*/15 * * * *',
        workersEnabled: false,
      });

      const testAlerts = new AlertsService(dualPrisma, auditService);
      const failOnce = vi
        .spyOn(testAlerts, 'createOrDeduplicate')
        .mockRejectedValueOnce(new Error('Simulated alert write interruption'));

      const sweeper = new MaintenanceSweeperWorker(
        inlineRedis,
        dualPrisma,
        testAlerts,
        auditService,
      );

      await expect(sweeper.sweepOfflineDevices(new Date(), [orgBId])).rejects.toThrow(
        'Simulated alert write interruption',
      );

      // Device status MUST remain STALE in PostgreSQL (no orphaned OFFLINE state)
      const afterFailureDev = await adminPrisma.gpsDevice.findUnique({ where: { id: devBId } });
      expect(afterFailureDev?.connectionStatus).toBe(DeviceConnectionStatus.STALE);

      // Retry with real AlertsService succeeds atomically
      failOnce.mockRestore();
      const recovery = await sweeper.sweepOfflineDevices(new Date(), [orgBId]);
      expect(recovery.markedOffline).toBe(1);
      expect(recovery.alertsRaised).toBe(1);

      const afterRecoveryDev = await adminPrisma.gpsDevice.findUnique({ where: { id: devBId } });
      expect(afterRecoveryDev?.connectionStatus).toBe(DeviceConnectionStatus.OFFLINE);

      const offlineAlert = await adminPrisma.alert.findFirst({
        where: { organizationId: orgBId, dedupKey: `device-offline:${devBId}` },
      });
      expect(offlineAlert).not.toBeNull();
    },
  );
});
