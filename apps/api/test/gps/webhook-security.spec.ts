import {
  BadRequestException,
  PayloadTooLargeException,
  UnauthorizedException,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { createHmac } from 'node:crypto';
import { json } from 'express';
import { TelemetryDataSource } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { GpsController } from '../../src/gps/gps.controller';
import { GpsService, MAX_WEBHOOK_PAYLOAD_BYTES } from '../../src/gps/gps.service';
import { SpatialQueryService } from '../../src/gps/spatial-query.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import { captureRawRequestBody, WEBHOOK_BODY_LIMIT } from '../../src/main';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('GPS Webhook Raw-Body Capture, Exact-Bytes HMAC & Replay Protection', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const cfgId = '22222222-2222-4222-8222-222222222222';
  const webhookSecret = 'super-strong-webhook-secret-key-2026';
  const encryptionService = new EncryptionService(
    Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'),
  );

  function signGeneric(secret: string, timestamp: string, rawBody: Buffer): string {
    const signed = Buffer.concat([Buffer.from(`${timestamp}.`, 'utf8'), rawBody]);
    return `sha256=${createHmac('sha256', secret).update(signed).digest('hex')}`;
  }

  function signThirdParty(secret: string, timestamp: string, rawBody: Buffer): string {
    const signed = Buffer.concat([Buffer.from(`v1:${timestamp}:`, 'utf8'), rawBody]);
    return `v1=${createHmac('sha256', secret).update(signed).digest('hex')}`;
  }

  function createHarness(options?: {
    providerCode?: string;
    integrationMode?: string;
    seenReplayKeys?: Set<string>;
    telemetryOutcome?: { accepted: number; duplicates: number; rejected: number };
  }) {
    const providerCode = options?.providerCode ?? 'GENERIC_WEBHOOK';
    const integrationMode = options?.integrationMode ?? 'GENERIC_WEBHOOK';
    const seenReplayKeys = options?.seenReplayKeys ?? new Set<string>();
    const encrypted = encryptionService.encryptSecret(
      JSON.stringify({ webhookSecret }),
      `${orgId}:${providerCode}`,
    );

    const receiptCreate = vi.fn(
      async (args: { data: { replayKey: string } }) => {
        if (seenReplayKeys.has(args.data.replayKey)) {
          const dupErr = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
          throw dupErr;
        }
        seenReplayKeys.add(args.data.replayKey);
        return { id: 'rcpt-1' };
      },
    );

    const prisma = {
      resolveActiveWebhookIntegration: vi.fn().mockResolvedValue({
        id: cfgId,
        organizationId: orgId,
        status: 'ACTIVE',
        credentialsEncrypted: encrypted,
        provider: { code: providerCode, integrationMode },
      }),
      runInTenantTransaction: vi.fn(
        async (_o: string, fn: (tx: { webhookReceipt: { create: typeof receiptCreate } }) => Promise<unknown>) =>
          fn({ webhookReceipt: { create: receiptCreate } }),
      ),
    } as unknown as PrismaService;

    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const processReadingsInTransaction = vi.fn().mockResolvedValue({
      accepted: options?.telemetryOutcome?.accepted ?? 1,
      duplicates: options?.telemetryOutcome?.duplicates ?? 0,
      rejected: options?.telemetryOutcome?.rejected ?? 0,
      telemetry: [],
    });
    const emitPostCommitEffects = vi.fn().mockResolvedValue(undefined);

    const gpsService = new GpsService(
      prisma,
      encryptionService,
      {} as EntitlementService,
      { record: auditRecord } as unknown as AuditService,
      { processReadingsInTransaction, emitPostCommitEffects } as unknown as TelemetryProcessorService,
    );

    return {
      gpsService,
      auditRecord,
      processReadings: processReadingsInTransaction,
      emitPostCommitEffects,
      receiptCreate,
    };
  }

  it('HTTP end-to-end rawBody capture preserves non-canonical whitespace & property order and enforces 256KB body limit', async () => {
    const { gpsService, processReadings } = createHarness();
    const moduleRef = await Test.createTestingModule({
      controllers: [GpsController],
      providers: [
        { provide: GpsService, useValue: gpsService },
        { provide: SpatialQueryService, useValue: {} },
      ],
    }).compile();

    const app = moduleRef.createNestApplication({ rawBody: true });
    app.use('/api/v1/gps/webhooks', json({ limit: WEBHOOK_BODY_LIMIT, verify: captureRawRequestBody }));
    app.use(json({ limit: '1mb', verify: captureRawRequestBody }));
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();
    await app.listen(0);

    try {
      const server = app.getHttpServer() as { address(): { port: number } };
      const baseUrl = `http://127.0.0.1:${server.address().port}`;
      const ts = String(Math.floor(Date.now() / 1000));

      // Non-canonical JSON whitespace AND property ordering (lng before lat, extra spaces)
      const nonCanonicalRaw = Buffer.from(
        '{  "lng": 72.8777,  "recordedAt": "2026-12-05T10:00:00Z", "lat" : 19.0760 , "deviceId": "HW-1" }',
        'utf8',
      );
      const validSig = signGeneric(webhookSecret, ts, nonCanonicalRaw);

      // 1. Valid request signed over non-canonical raw bytes MUST SUCCEED
      const validRes = await fetch(`${baseUrl}/api/v1/gps/webhooks/${cfgId}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-fleetos-timestamp': ts,
          'x-fleetos-signature': validSig,
          'x-fleetos-nonce': 'delivery-nonce-0001',
        },
        body: nonCanonicalRaw,
      });
      expect(validRes.status).toBe(200);
      expect(processReadings).toHaveBeenCalledWith(
        expect.anything(),
        orgId,
        cfgId,
        expect.arrayContaining([
          expect.objectContaining({
            deviceIdentifier: 'HW-1',
            latitude: 19.076,
            longitude: 72.8777,
            dataSource: TelemetryDataSource.WEBHOOK,
          }),
        ]),
      );

      // 2. Re-sending the exact same JSON content formatted cleanly MUST FAIL HMAC verification
      const canonicalWhitespace = Buffer.from(
        '{"lng":72.8777,"recordedAt":"2026-12-05T10:00:00Z","lat":19.076,"deviceId":"HW-1"}',
        'utf8',
      );
      const wsRes = await fetch(`${baseUrl}/api/v1/gps/webhooks/${cfgId}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-fleetos-timestamp': ts,
          'x-fleetos-signature': validSig,
          'x-fleetos-nonce': 'delivery-nonce-0002',
        },
        body: canonicalWhitespace,
      });
      expect(wsRes.status).toBe(401);

      // 3. Replaying the exact same signed request MUST FAIL replay check
      const replayRes = await fetch(`${baseUrl}/api/v1/gps/webhooks/${cfgId}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-fleetos-timestamp': ts,
          'x-fleetos-signature': validSig,
          'x-fleetos-nonce': 'delivery-nonce-0001',
        },
        body: nonCanonicalRaw,
      });
      expect(replayRes.status).toBe(401);

      // 4. Oversized >256KB webhook payload MUST be rejected with 413 Payload Too Large
      const hugeBody = Buffer.from(
        JSON.stringify({
          deviceId: 'HW-1',
          lat: 19.076,
          lng: 72.8777,
          recordedAt: '2026-12-05T10:00:00Z',
          padding: 'x'.repeat(MAX_WEBHOOK_PAYLOAD_BYTES + 4096),
        }),
        'utf8',
      );
      const oversizedRes = await fetch(`${baseUrl}/api/v1/gps/webhooks/${cfgId}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-fleetos-timestamp': ts,
          'x-fleetos-signature': signGeneric(webhookSecret, ts, hugeBody),
        },
        body: hugeBody,
      });
      expect(oversizedRes.status).toBe(413);
    } finally {
      await app.close();
    }
  });

  it('supports THIRD_PARTY_WEBHOOK provider-specific signature specification & events envelope', async () => {
    const { gpsService, processReadings } = createHarness({
      providerCode: 'THIRD_PARTY_WEBHOOK',
      integrationMode: 'THIRD_PARTY_HARDWARE',
    });
    const now = new Date('2026-12-05T12:00:00Z');
    const ts = now.toISOString();
    const rawBody = Buffer.from(
      JSON.stringify({
        events: [
          {
            unitId: 'OEM-UNIT-99',
            latitude: 12.9716,
            longitude: 77.5946,
            speed: 54,
            eventTime: '2026-12-05T11:59:50Z',
          },
        ],
      }),
      'utf8',
    );

    const outcome = await gpsService.ingestWebhook({
      integrationConfigId: cfgId,
      rawBody,
      headers: {
        webhookTimestamp: ts,
        webhookSignature: signThirdParty(webhookSecret, ts, rawBody),
        webhookId: 'vendor-msg-abc-123',
      },
      now,
    });

    expect(outcome.accepted).toBe(1);
    expect(processReadings).toHaveBeenCalledWith(
      expect.anything(),
      orgId,
      cfgId,
      expect.arrayContaining([
        expect.objectContaining({
          deviceIdentifier: 'OEM-UNIT-99',
          dataSource: TelemetryDataSource.THIRD_PARTY_HARDWARE,
        }),
      ]),
    );
  });

  it('rejects modified payloads, reordered keys under existing signature, expired timestamps, malformed payloads, and secret leakage in audits', async () => {
    const { gpsService, auditRecord } = createHarness();
    const now = new Date('2026-12-05T12:00:00Z');
    const validTs = String(Math.floor(now.getTime() / 1000));

    const originalBytes = Buffer.from(
      '{"deviceId":"HW-1","lat":19.076,"lng":72.877,"recordedAt":"2026-12-05T11:59:00Z"}',
      'utf8',
    );
    const sig = signGeneric(webhookSecret, validTs, originalBytes);

    // Modified payload value
    await expect(
      gpsService.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody: Buffer.from(
          '{"deviceId":"HW-1","lat":19.077,"lng":72.877,"recordedAt":"2026-12-05T11:59:00Z"}',
          'utf8',
        ),
        headers: { fleetosTimestamp: validTs, fleetosSignature: sig },
        now,
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Different property ordering under original signature
    await expect(
      gpsService.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody: Buffer.from(
          '{"lng":72.877,"lat":19.076,"deviceId":"HW-1","recordedAt":"2026-12-05T11:59:00Z"}',
          'utf8',
        ),
        headers: { fleetosTimestamp: validTs, fleetosSignature: sig },
        now,
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Expired timestamp (> 5 minutes old)
    const expiredTs = String(Math.floor((now.getTime() - 10 * 60 * 1000) / 1000));
    await expect(
      gpsService.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody: originalBytes,
        headers: {
          fleetosTimestamp: expiredTs,
          fleetosSignature: signGeneric(webhookSecret, expiredTs, originalBytes),
        },
        now,
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Future timestamp beyond skew
    const futureTs = String(Math.floor((now.getTime() + 10 * 60 * 1000) / 1000));
    await expect(
      gpsService.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody: originalBytes,
        headers: {
          fleetosTimestamp: futureTs,
          fleetosSignature: signGeneric(webhookSecret, futureTs, originalBytes),
        },
        now,
      }),
    ).rejects.toThrow(UnauthorizedException);

    // Malformed JSON even when validly signed
    const badJsonBytes = Buffer.from('{broken-json', 'utf8');
    await expect(
      gpsService.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody: badJsonBytes,
        headers: {
          fleetosTimestamp: validTs,
          fleetosSignature: signGeneric(webhookSecret, validTs, badJsonBytes),
        },
        now,
      }),
    ).rejects.toThrow(BadRequestException);

    // Schema-invalid payload (boolean latitude instead of number)
    const badSchemaBytes = Buffer.from(
      '{"deviceId":"HW-1","lat":true,"lng":72.877,"recordedAt":"2026-12-05T11:59:00Z"}',
      'utf8',
    );
    await expect(
      gpsService.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody: badSchemaBytes,
        headers: {
          fleetosTimestamp: validTs,
          fleetosSignature: signGeneric(webhookSecret, validTs, badSchemaBytes),
          fleetosNonce: 'nonce-bad-schema-1',
        },
        now,
      }),
    ).rejects.toThrow(BadRequestException);

    // Oversized buffer rejected directly in GpsService
    await expect(
      gpsService.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody: Buffer.alloc(MAX_WEBHOOK_PAYLOAD_BYTES + 1, 97),
        headers: { fleetosTimestamp: validTs, fleetosSignature: sig },
        now,
      }),
    ).rejects.toThrow(PayloadTooLargeException);

    // Verify audit logs never contain secret or signature strings
    const serializedAudits = JSON.stringify(auditRecord.mock.calls);
    expect(serializedAudits).not.toContain(webhookSecret);
    expect(serializedAudits).not.toContain(sig);
  });

  it('propagates duplicate telemetry count from TelemetryProcessorService cleanly', async () => {
    const { gpsService } = createHarness({
      telemetryOutcome: { accepted: 0, duplicates: 2, rejected: 0 },
    });
    const now = new Date('2026-12-05T12:00:00Z');
    const ts = String(Math.floor(now.getTime() / 1000));
    const batchBytes = Buffer.from(
      JSON.stringify([
        { deviceId: 'HW-1', lat: 19.076, lng: 72.877, recordedAt: '2026-12-05T11:58:00Z' },
        { deviceId: 'HW-1', lat: 19.076, lng: 72.877, recordedAt: '2026-12-05T11:58:00Z' },
      ]),
      'utf8',
    );

    const outcome = await gpsService.ingestWebhook({
      integrationConfigId: cfgId,
      rawBody: batchBytes,
      headers: {
        fleetosTimestamp: ts,
        fleetosSignature: signGeneric(webhookSecret, ts, batchBytes),
      },
      now,
    });

    expect(outcome.duplicates).toBe(2);
    expect(outcome.accepted).toBe(0);
  });

  it('rolls back webhook receipt cleanly on telemetry processing failure without emitting post-commit effects', async () => {
    const encryption = encryptionService;
    const providerCode = 'GENERIC_WEBHOOK';
    const seenReplayKeys = new Set<string>();
    const encrypted = encryption.encryptSecret(
      JSON.stringify({ webhookSecret }),
      `${orgId}:${providerCode}`,
    );

    const receiptCreate = vi.fn(async (args: { data: { replayKey: string } }) => {
      if (seenReplayKeys.has(args.data.replayKey)) {
        throw Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
      }
      seenReplayKeys.add(args.data.replayKey);
      return { id: 'rcpt-rollback-1' };
    });

    const prisma = {
      resolveActiveWebhookIntegration: vi.fn().mockResolvedValue({
        id: cfgId,
        organizationId: orgId,
        status: 'ACTIVE',
        credentialsEncrypted: encrypted,
        provider: { code: providerCode, integrationMode: 'GENERIC_WEBHOOK' },
      }),
      runInTenantTransaction: vi.fn(
        async (_o: string, fn: (tx: { webhookReceipt: { create: typeof receiptCreate } }) => Promise<unknown>) => {
          const rollbackSnapshot = new Set(seenReplayKeys);
          try {
            return await fn({ webhookReceipt: { create: receiptCreate } });
          } catch (error) {
            seenReplayKeys.clear();
            for (const key of rollbackSnapshot) {
              seenReplayKeys.add(key);
            }
            throw error;
          }
        },
      ),
    } as unknown as PrismaService;

    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const processReadingsInTransaction = vi
      .fn()
      .mockRejectedValueOnce(new Error('Simulated DB constraint failure inside telemetry batch'))
      .mockResolvedValueOnce({
        accepted: 1,
        duplicates: 0,
        rejected: 0,
        telemetry: [],
      });
    const emitPostCommitEffects = vi.fn().mockResolvedValue(undefined);

    const gpsService = new GpsService(
      prisma,
      encryption,
      {} as EntitlementService,
      { record: auditRecord } as unknown as AuditService,
      { processReadingsInTransaction, emitPostCommitEffects } as unknown as TelemetryProcessorService,
    );

    const now = new Date('2026-12-05T12:00:00Z');
    const ts = String(Math.floor(now.getTime() / 1000));
    const rawBody = Buffer.from(
      JSON.stringify({
        deviceId: 'HW-1',
        lat: 19.076,
        lng: 72.8777,
        recordedAt: '2026-12-05T11:59:30Z',
      }),
      'utf8',
    );
    const sig = signGeneric(webhookSecret, ts, rawBody);

    await expect(
      gpsService.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody,
        headers: {
          fleetosTimestamp: ts,
          fleetosSignature: sig,
          fleetosNonce: 'retryable-delivery-001',
        },
        now,
      }),
    ).rejects.toThrow('Simulated DB constraint failure inside telemetry batch');

    expect(emitPostCommitEffects).not.toHaveBeenCalled();
    expect(seenReplayKeys.size).toBe(0);
    expect(
      auditRecord.mock.calls.some(
        (call) => (call[0] as { action?: string })?.action === 'GPS_WEBHOOK_INGESTED',
      ),
    ).toBe(false);

    // Retry with identical signed delivery succeeds because failed transaction rolled back webhook_receipts
    const retryOutcome = await gpsService.ingestWebhook({
      integrationConfigId: cfgId,
      rawBody,
      headers: {
        fleetosTimestamp: ts,
        fleetosSignature: sig,
        fleetosNonce: 'retryable-delivery-001',
      },
      now,
    });
    expect(retryOutcome.accepted).toBe(1);
    expect(emitPostCommitEffects).toHaveBeenCalledTimes(1);
    expect(seenReplayKeys.size).toBe(1);
  });

  it('rejects inbound webhooks fail-closed when the organization is SUSPENDED', async () => {
    const suspendedGps = new GpsService(
      {
        resolveActiveWebhookIntegration: vi.fn().mockResolvedValue({
          id: cfgId,
          organizationId: orgId,
          status: 'ACTIVE',
          credentialsEncrypted: encryptionService.encryptSecret(
            JSON.stringify({ webhookSecret }),
            `${orgId}:GENERIC_WEBHOOK`,
          ),
          provider: { code: 'GENERIC_WEBHOOK', integrationMode: 'GENERIC_WEBHOOK' },
        }),
        runInTenantTransaction: vi.fn((_o: string, fn: (tx: unknown) => Promise<unknown>) =>
          fn({
            organization: {
              findUnique: vi.fn().mockResolvedValue({ status: 'SUSPENDED' }),
            },
            webhookReceipt: {
              create: vi.fn(),
            },
          }),
        ),
      } as unknown as PrismaService,
      encryptionService,
      {} as EntitlementService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
      {
        processReadingsInTransaction: vi.fn(),
        emitPostCommitEffects: vi.fn(),
      } as unknown as TelemetryProcessorService,
    );

    const now = new Date('2026-12-05T12:00:00Z');
    const ts = String(Math.floor(now.getTime() / 1000));
    const rawBody = Buffer.from(
      JSON.stringify({
        deviceId: 'HW-1',
        lat: 19.076,
        lng: 72.8777,
        recordedAt: '2026-12-05T11:59:30Z',
      }),
      'utf8',
    );
    await expect(
      suspendedGps.ingestWebhook({
        integrationConfigId: cfgId,
        rawBody,
        headers: {
          fleetosTimestamp: ts,
          fleetosSignature: signGeneric(webhookSecret, ts, rawBody),
          fleetosNonce: 'suspended-org-check-001',
        },
        now,
      }),
    ).rejects.toThrow(/Organization is suspended/i);
  });
});
