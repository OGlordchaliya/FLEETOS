import { BadRequestException, ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { createServer } from 'node:net';
import {
  AlertPriority,
  AlertType,
  AuthContext,
  GeofenceShapeType,
  PermissionCode,
  ReportType,
  Role,
} from '@fleetos/shared-types';
import {
  AuthTokenType,
  MembershipStatus,
  ReportExportStatus as PrismaReportExportStatus,
  RoleCode,
  SubscriptionStatus,
} from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { AiAssistantService } from '../../src/ai/ai-assistant.service';
import type { AiQuotaService } from '../../src/ai/ai-quota.service';
import { GeminiLlmProvider, type LlmOrchestratorService } from '../../src/ai/llm-provider.interface';
import { AlertsService } from '../../src/alerts/alerts.service';
import type { AuditService } from '../../src/audit/audit.service';
import { AuthService } from '../../src/auth/auth.service';
import type { PasswordService } from '../../src/auth/password.service';
import type { EncryptionService } from '../../src/common/crypto/encryption.service';
import type { ObjectStorageService } from '../../src/documents/object-storage.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { GeofencesService } from '../../src/geofences/geofences.service';
import { GpsService, resolveLiveTrackingLimit } from '../../src/gps/gps.service';
import { TelemetryProcessorService } from '../../src/gps/telemetry-processor.service';
import type { TelemetryGateway } from '../../src/gps/telemetry.gateway';
import { MailerService } from '../../src/notifications/mailer.service';
import { OrganizationsService } from '../../src/organizations/organizations.service';
import type { PrismaService } from '../../src/prisma/prisma.service';
import { MaintenanceSweeperWorker } from '../../src/queues/maintenance-sweeper.worker';
import {
  JOB_DRAIN_AUDIT_OUTBOX,
  JOB_PURGE_EXPIRED_EXPORTS,
  JOB_PURGE_EXPIRED_RECEIPTS,
  JOB_SCAN_EXPIRING_DOCUMENTS,
  JOB_SWEEP_OFFLINE_DEVICES,
} from '../../src/queues/queue.constants';
import { resolveQueueRuntimeConfig } from '../../src/queues/queue.config';
import type { RedisService } from '../../src/queues/redis.service';
import { TelemetryQueueService } from '../../src/queues/telemetry-queue.service';
import { ReportExportJobsService } from '../../src/reports/report-export-jobs.service';
import { ReportsController } from '../../src/reports/reports.controller';
import { resolveMaxReportRows, type ReportsService } from '../../src/reports/reports.service';

describe('Backend Remediation Regression Suite (AUDIT-NEW-01..17)', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const userId = '22222222-2222-4222-8222-222222222222';
  const auth: AuthContext = {
    userId,
    sessionId: '33333333-3333-4333-8333-333333333333',
    organizationId: orgId,
    email: 'owner@acme.test',
    role: Role.ORG_OWNER,
    permissions: Object.values(PermissionCode),
    isPlatformSuperAdmin: false,
  };
  const meta = { ipAddress: '127.0.0.1', userAgent: 'vitest' };

  it('AUDIT-NEW-01: rejects concurrent replay when atomic updateMany returns count=0 for email verify, password reset & invite accept', async () => {
    const authTokenTx = {
      authToken: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      user: { update: vi.fn() },
    };
    const authDb = {
      authToken: {
        findUnique: vi
          .fn()
          .mockResolvedValueOnce({
            id: 'tok-1',
            userId,
            type: AuthTokenType.EMAIL_VERIFICATION,
            usedAt: null,
            expiresAt: new Date(Date.now() + 60_000),
          })
          .mockResolvedValueOnce({
            id: 'tok-2',
            userId,
            type: AuthTokenType.PASSWORD_RESET,
            usedAt: null,
            expiresAt: new Date(Date.now() + 60_000),
          }),
      },
      $transaction: vi.fn((fn: (tx: typeof authTokenTx) => Promise<unknown>) => fn(authTokenTx)),
    };
    const authSvc = new AuthService(
      { getAuthClient: () => authDb, revokeAllUserSessions: vi.fn() } as unknown as PrismaService,
      { hash: vi.fn().mockResolvedValue('hashed-pw') } as unknown as PasswordService,
      { hashOpaqueToken: vi.fn().mockReturnValue('a'.repeat(64)) } as unknown as EncryptionService,
      {} as never,
      { record: vi.fn() } as unknown as AuditService,
    );

    await expect(authSvc.confirmEmailVerification('raw-tok-1', meta)).rejects.toThrow(
      BadRequestException,
    );
    await expect(
      authSvc.confirmPasswordReset('raw-tok-2', 'NewStrongPass#2026!', meta),
    ).rejects.toThrow(BadRequestException);
    expect(authTokenTx.user.update).not.toHaveBeenCalled();

    const orgTx = {
      organizationInvitation: { updateMany: vi.fn().mockResolvedValue({ count: 0 }) },
      organizationMembership: { upsert: vi.fn() },
    };
    const orgSvc = new OrganizationsService(
      {
        findInvitationByTokenHash: vi.fn().mockResolvedValue({
          id: 'inv-1',
          organizationId: orgId,
          email: auth.email,
          roleId: 'role-1',
          roleCode: RoleCode.DISPATCHER,
          invitedById: userId,
          expiresAt: new Date(Date.now() + 60_000),
          acceptedAt: null,
        }),
        runInTenantTransaction: vi.fn((_o: string, fn: (tx: typeof orgTx) => Promise<unknown>) =>
          fn(orgTx),
        ),
      } as unknown as PrismaService,
      authSvc,
      { record: vi.fn() } as unknown as AuditService,
      {} as EntitlementService,
      { hashOpaqueToken: vi.fn().mockReturnValue('b'.repeat(64)) } as unknown as EncryptionService,
    );

    await expect(orgSvc.acceptInvitation(auth, 'raw-invite-token')).rejects.toThrow(
      BadRequestException,
    );
    expect(orgTx.organizationMembership.upsert).not.toHaveBeenCalled();
  });

  it('AUDIT-NEW-04: createInvitation sends email post-commit without exposing raw token and guards last ORG_OWNER', async () => {
    const rawToken = 'secret-invite-raw-token-value-123456';
    const sendMail = vi.fn().mockResolvedValue({ sent: true, status: 'sent', detail: 'ok' });
    const tx = {
      organizationMembership: {
        findFirst: vi.fn().mockResolvedValue(null),
        count: vi.fn().mockResolvedValue(1),
        update: vi.fn(),
      },
      role: { findUnique: vi.fn().mockResolvedValue({ id: 'role-disp', code: RoleCode.DISPATCHER }) },
      organizationInvitation: {
        create: vi.fn().mockResolvedValue({
          id: 'inv-1',
          email: 'new@acme.test',
          expiresAt: new Date('2026-12-20T00:00:00.000Z'),
          createdAt: new Date('2026-12-17T00:00:00.000Z'),
        }),
      },
    };
    const orgSvc = new OrganizationsService(
      {
        runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService,
      {} as AuthService,
      { record: vi.fn() } as unknown as AuditService,
      { assertUserQuota: vi.fn().mockResolvedValue(undefined) } as unknown as EntitlementService,
      {
        generateOpaqueToken: vi.fn().mockReturnValue(rawToken),
        hashOpaqueToken: vi.fn().mockReturnValue('c'.repeat(64)),
      } as unknown as EncryptionService,
      {
        isConfigured: vi.fn().mockReturnValue(true),
        sendTransactionalEmail: sendMail,
      } as unknown as MailerService,
    );

    const inv = await orgSvc.createInvitation(auth, {
      email: 'new@acme.test',
      role: Role.DISPATCHER,
    });
    expect(inv.emailDeliveryStatus).toBe('sent');
    expect(JSON.stringify(inv)).not.toContain(rawToken);
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'new@acme.test',
        textBody: expect.stringContaining(rawToken),
      }),
    );

    // Block demoting & suspending last active ORG_OWNER
    tx.organizationMembership.findFirst.mockResolvedValue({
      id: 'mem-owner',
      userId,
      status: MembershipStatus.ACTIVE,
      role: { code: RoleCode.ORG_OWNER },
      user: { id: userId, email: auth.email, fullName: 'Owner' },
    });
    await expect(orgSvc.updateMemberRole(auth, 'mem-owner', Role.VIEWER)).rejects.toThrow(
      BadRequestException,
    );
    await expect(orgSvc.suspendMember(auth, 'mem-owner')).rejects.toThrow(BadRequestException);
    expect(tx.organizationMembership.update).not.toHaveBeenCalled();
  });

  it('AUDIT-NEW-06: MailerService handles multi-line EHLO 250- replies, AUTH PLAIN, and refuses cleartext in production', async () => {
    const received: string[] = [];
    const server = createServer((sock) => {
      sock.write('220 mock.smtp ESMTP Ready\r\n');
      let buf = '';
      let inData = false;
      sock.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        while (buf.includes('\r\n')) {
          const idx = buf.indexOf('\r\n');
          const line = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          received.push(line);
          if (inData) {
            if (line === '.') {
              inData = false;
              sock.write('250 2.0.0 Queued\r\n');
            }
            continue;
          }
          if (line.startsWith('EHLO')) {
            sock.write('250-mock.smtp\r\n250-AUTH PLAIN LOGIN\r\n250 OK\r\n');
          } else if (line.startsWith('AUTH PLAIN')) {
            sock.write('235 2.7.0 Authenticated\r\n');
          } else if (line.startsWith('MAIL FROM') || line.startsWith('RCPT TO')) {
            sock.write('250 OK\r\n');
          } else if (line === 'DATA') {
            inData = true;
            sock.write('354 End with dot\r\n');
          } else if (line === 'QUIT') {
            sock.write('221 Bye\r\n');
            sock.end();
          }
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const prevEnv = { ...process.env };
    try {
      process.env.NODE_ENV = 'test';
      process.env.SMTP_HOST = '127.0.0.1';
      process.env.SMTP_PORT = String(port);
      process.env.SMTP_SECURE = 'false';
      process.env.SMTP_USER = 'fleetos';
      process.env.SMTP_PASS = 'secret-pass';

      const mailer = new MailerService();
      const ok = await mailer.sendTransactionalEmail({
        to: 'ops@acme.test',
        subject: 'Hello',
        textBody: 'Line 1\n.dotted',
      });
      expect(ok.sent).toBe(true);
      expect(received.some((l) => l.startsWith('AUTH PLAIN '))).toBe(true);
      expect(received).toContain('..dotted');

      // Production MUST refuse cleartext without SMTP_ALLOW_INSECURE=true
      process.env.NODE_ENV = 'production';
      delete process.env.SMTP_ALLOW_INSECURE;
      const blocked = await mailer.sendTransactionalEmail({
        to: 'ops@acme.test',
        subject: 'Prod',
        textBody: 'body',
      });
      expect(blocked.sent).toBe(false);
      expect(blocked.status).toBe('failed');
      expect(blocked.detail).toContain('TLS/STARTTLS');
    } finally {
      process.env = prevEnv;
      server.close();
    }
  });

  it('AUDIT-NEW-07: AlertsService.dispatchAlertEmails enforces emailEnabled & minPriority preferences', async () => {
    const sendMail = vi.fn().mockResolvedValue({ sent: true, status: 'sent', detail: 'ok' });
    const tx = {
      organizationMembership: {
        findMany: vi.fn().mockResolvedValue([
          { userId: 'u-optout', user: { email: 'optout@acme.test' } },
          { userId: 'u-high', user: { email: 'high@acme.test' } },
          { userId: 'u-default', user: { email: 'default@acme.test' } },
        ]),
      },
      notificationPreference: {
        findMany: vi.fn().mockResolvedValue([
          { userId: 'u-optout', emailEnabled: false, minPriority: AlertPriority.LOW },
          { userId: 'u-high', emailEnabled: true, minPriority: AlertPriority.HIGH },
        ]),
      },
    };
    const svc = new AlertsService(
      {
        runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService,
      { record: vi.fn() } as unknown as AuditService,
      {
        isConfigured: vi.fn().mockReturnValue(true),
        sendTransactionalEmail: sendMail,
      } as unknown as MailerService,
    );

    const sent = await svc.dispatchAlertEmails(
      {
        organizationId: orgId,
        type: AlertType.DEVICE_OFFLINE,
        priority: AlertPriority.MEDIUM,
        description: 'Tracker silent',
      },
      'alert-1',
    );
    expect(sent).toBe(1); // Only u-default matches MEDIUM; u-optout disabled; u-high wants >= HIGH.
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail).toHaveBeenCalledWith(expect.objectContaining({ to: 'default@acme.test' }));
  });

  it('AUDIT-NEW-08: ReportExportJobsService fails honestly without S3, rejects invalid formats, and purges expired artifacts', async () => {
    const jobsSvcUnconfigured = new ReportExportJobsService(
      {} as PrismaService,
      {} as ReportsService,
      { record: vi.fn() } as unknown as AuditService,
      { isConfigured: vi.fn().mockReturnValue(false) } as unknown as ObjectStorageService,
    );
    await expect(
      jobsSvcUnconfigured.createJob(auth, ReportType.COST_PER_KM, 'CSV', {}),
    ).rejects.toThrow(ServiceUnavailableException);

    const controller = new ReportsController({} as ReportsService, jobsSvcUnconfigured);
    await expect(
      controller.createExportJob(auth, ReportType.COST_PER_KM, 'XLSX', undefined, undefined, undefined),
    ).rejects.toThrow(BadRequestException);

    expect(resolveMaxReportRows()).toBeGreaterThanOrEqual(10);

    const deleteObject = vi.fn().mockResolvedValue(undefined);
    const update = vi.fn().mockResolvedValue({});
    const tx = {
      reportExportJob: {
        findMany: vi.fn().mockResolvedValue([{ id: 'job-exp', storageKey: `org/${orgId}/exports/job-exp.csv` }]),
        update,
      },
    };
    const jobsSvc = new ReportExportJobsService(
      {
        runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService,
      {} as ReportsService,
      { record: vi.fn() } as unknown as AuditService,
      {
        isConfigured: vi.fn().mockReturnValue(true),
        deleteObject,
      } as unknown as ObjectStorageService,
    );

    const purged = await jobsSvc.purgeExpiredArtifacts(orgId);
    expect(purged).toBe(1);
    expect(deleteObject).toHaveBeenCalledWith(orgId, `org/${orgId}/exports/job-exp.csv`);
    expect(update).toHaveBeenCalledWith({
      where: { id: 'job-exp' },
      data: { storageKey: null, storageBucket: null },
    });

    // Verify CANCELLED state prevents artifact upload overwrite
    const runningRow = { status: PrismaReportExportStatus.CANCELLED };
    const cancelTx = {
      reportExportJob: {
        create: vi.fn().mockResolvedValue({ id: 'job-cancel' }),
        updateMany: vi.fn().mockResolvedValue({ count: 0 }),
        findFirst: vi.fn().mockResolvedValue({
          id: 'job-cancel',
          reportType: ReportType.COST_PER_KM,
          format: 'CSV',
          status: runningRow.status,
          rowCount: null,
          sizeBytes: null,
          errorMessage: null,
          expiresAt: null,
          completedAt: null,
          createdAt: new Date(),
        }),
      },
    };
    const putObject = vi.fn();
    const cancelSvc = new ReportExportJobsService(
      {
        runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof cancelTx) => Promise<unknown>) =>
          fn(cancelTx),
        ),
      } as unknown as PrismaService,
      {} as ReportsService,
      { record: vi.fn() } as unknown as AuditService,
      { isConfigured: vi.fn().mockReturnValue(true), putObject } as unknown as ObjectStorageService,
    );
    const view = await cancelSvc.createJob(auth, ReportType.COST_PER_KM, 'CSV', {});
    expect(view.status).toBe('CANCELLED');
    expect(putObject).not.toHaveBeenCalled();
  });

  it('AUDIT-NEW-09: EntitlementService blocks PAST_DUE, CANCELLED & expired TRIALING subscriptions', async () => {
    const makeSvc = (status: SubscriptionStatus, trialEndsAt: Date | null) =>
      new EntitlementService({
        subscription: {
          findUnique: vi.fn().mockResolvedValue({
            status,
            trialEndsAt,
            maxVehicles: 10,
            maxUsers: 10,
            maxGpsDevices: 10,
          }),
        },
        vehicle: { count: vi.fn().mockResolvedValue(0) },
        organizationMembership: { count: vi.fn().mockResolvedValue(0) },
        organizationInvitation: { count: vi.fn().mockResolvedValue(0) },
        gpsDevice: { count: vi.fn().mockResolvedValue(0) },
      } as unknown as PrismaService);

    await expect(makeSvc(SubscriptionStatus.PAST_DUE, null).assertVehicleQuota(orgId)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(makeSvc(SubscriptionStatus.CANCELLED, null).assertUserQuota(orgId)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(
      makeSvc(SubscriptionStatus.TRIALING, new Date(Date.now() - 1000)).assertGpsDeviceQuota(orgId),
    ).rejects.toThrow(ForbiddenException);
  });

  it('AUDIT-NEW-13: sweepExpiringDocuments escalates already-warned expired docs to CRITICAL doc-expired:<id>', async () => {
    const createOrDeduplicate = vi.fn().mockResolvedValue({ id: 'a-1', deduplicated: false });
    const docUpdate = vi.fn();
    const tx = {
      document: {
        findMany: vi.fn().mockResolvedValue([
          {
            id: 'doc-1',
            title: 'Insurance',
            category: 'INSURANCE',
            entityType: 'VEHICLE',
            entityId: 'veh-1',
            expiresAt: new Date('2026-12-01T00:00:00.000Z'),
            expiryAlertedAt: new Date('2026-11-15T00:00:00.000Z'),
          },
        ]),
        update: docUpdate,
      },
    };
    const worker = new MaintenanceSweeperWorker(
      { getConfig: () => ({ workersEnabled: false }) } as unknown as RedisService,
      {
        runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService,
      { createOrDeduplicate } as unknown as AlertsService,
      { record: vi.fn() } as unknown as AuditService,
    );

    const out = await worker.sweepExpiringDocuments(new Date('2026-12-17T00:00:00.000Z'), 30, [orgId]);
    expect(out.alertsRaised).toBe(1);
    expect(createOrDeduplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        priority: AlertPriority.CRITICAL,
        dedupKey: 'doc-expired:doc-1',
      }),
      tx,
    );
    expect(docUpdate).not.toHaveBeenCalled();
  });

  it('AUDIT-NEW-15: charges tokens on tool-less LLM calls and sends Gemini API key via x-goog-api-key header', async () => {
    const recordUsage = vi.fn().mockResolvedValue(undefined);
    const aiSvc = new AiAssistantService(
      {} as PrismaService,
      {
        getEntitlements: vi.fn().mockResolvedValue({ limits: { aiAssistantEnabled: true } }),
      } as unknown as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
      { getDefinitions: () => [], executeTool: vi.fn() } as never,
      {
        resolveProvider: () => ({
          providerName: 'gemini',
          isConfigured: () => true,
          selectTool: vi.fn().mockResolvedValue({
            provider: 'gemini',
            selectedToolName: null,
            tokensUsed: 42,
          }),
        }),
      } as unknown as LlmOrchestratorService,
      { assertWithinQuota: vi.fn(), recordUsage } as unknown as AiQuotaService,
    );

    const res = await aiSvc.answerQuery(auth, 'What is the weather tomorrow?');
    expect(res.requiresClarification).toBe(true);
    expect(recordUsage).toHaveBeenCalledWith(orgId, userId, 'gemini', 'no_tool_selected', 42);

    const origFetch = globalThis.fetch;
    const fetchSpy = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ candidates: [], usageMetadata: { totalTokenCount: 10 } }),
    });
    globalThis.fetch = fetchSpy as unknown as typeof fetch;
    try {
      const provider = new GeminiLlmProvider('test-gemini-key-over-16-chars');
      await provider.selectTool('hi', []);
      const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
      expect(url).not.toContain('key=');
      expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(
        'test-gemini-key-over-16-chars',
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('AUDIT-NEW-17: GeofencesService passes caller transaction into AlertsService for atomic commit/rollback', async () => {
    const createOrDeduplicate = vi.fn().mockResolvedValue({ id: 'a-gf', deduplicated: false });
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([
        {
          geofence_id: 'gf-1',
          geofence_name: 'Depot',
          last_inside: false,
          is_inside: true,
        },
      ]),
      geofenceVehicle: { update: vi.fn().mockResolvedValue({}) },
      geofenceEvent: { create: vi.fn().mockResolvedValue({}) },
    };
    const svc = new GeofencesService(
      {
        runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService,
      { createOrDeduplicate } as unknown as AlertsService,
      { record: vi.fn() } as unknown as AuditService,
    );

    const events = await svc.evaluateTelemetryPoint(
      orgId,
      'veh-1',
      { lat: 19.076, lng: 72.8777 },
      new Date('2026-12-17T10:00:00.000Z'),
    );
    expect(events).toEqual(['ENTER']);
    expect(createOrDeduplicate).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: orgId,
        type: AlertType.GEOFENCE_ENTER,
      }),
      tx,
    );
    expect(GeofenceShapeType.CIRCLE).toBe('CIRCLE');
  });

  it('Pass 2: TelemetryProcessorService isolates per-point broadcast, geofence & speed-alert errors', async () => {
    const broadcastTelemetry = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('redis://user:supersecret@localhost:6379 down');
      })
      .mockImplementation(() => undefined);
    const evaluateTelemetryPoint = vi
      .fn()
      .mockRejectedValueOnce(new Error('transient geofence failure'))
      .mockResolvedValue([]);
    const createOrDeduplicate = vi
      .fn()
      .mockRejectedValueOnce(new Error('transient alert failure'))
      .mockResolvedValue({ id: 'spd-2', deduplicated: false });

    const processor = new TelemetryProcessorService(
      {} as PrismaService,
      { evaluateTelemetryPoint } as unknown as GeofencesService,
      { createOrDeduplicate } as unknown as AlertsService,
      { broadcastTelemetry } as unknown as TelemetryGateway,
    );

    const makePoint = (vehicleId: string) => ({
      vehicleId,
      deviceId: 'dev-1',
      deviceIdentifier: 'DEV-1',
      latitude: 19.076,
      longitude: 72.8777,
      speedKmh: 135,
      heading: 90,
      ignitionOn: true,
      odometerKm: 100,
      accuracyMeters: 5,
      recordedAt: '2026-12-17T10:00:00.000Z',
      receivedAt: '2026-12-17T10:00:01.000Z',
      dataSource: 'REAL_WEBHOOK' as never,
      isSimulated: false,
      connectionStatus: 'ONLINE' as never,
    });

    await expect(
      processor.emitPostCommitEffects(orgId, {
        accepted: 2,
        duplicates: 0,
        rejected: 0,
        telemetry: [makePoint('veh-1'), makePoint('veh-2')],
      }),
    ).resolves.toBeUndefined();

    expect(broadcastTelemetry).toHaveBeenCalledTimes(2);
    expect(evaluateTelemetryPoint).toHaveBeenCalledTimes(2);
    expect(evaluateTelemetryPoint).toHaveBeenNthCalledWith(
      2,
      orgId,
      'veh-2',
      { lat: 19.076, lng: 72.8777 },
      expect.any(Date),
    );
    expect(createOrDeduplicate).toHaveBeenCalledTimes(2);
    expect(createOrDeduplicate).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        organizationId: orgId,
        vehicleId: 'veh-2',
        type: AlertType.SPEED_THRESHOLD,
      }),
    );
  });

  it('Pass 2: resolveLiveTrackingLimit clamps bounds and GpsService.getLiveTracking applies take', async () => {
    const prev = process.env.LIVE_TRACKING_MAX_VEHICLES;
    try {
      delete process.env.LIVE_TRACKING_MAX_VEHICLES;
      expect(resolveLiveTrackingLimit()).toBe(1000);
      process.env.LIVE_TRACKING_MAX_VEHICLES = '0';
      expect(resolveLiveTrackingLimit()).toBe(1);
      process.env.LIVE_TRACKING_MAX_VEHICLES = '99999';
      expect(resolveLiveTrackingLimit()).toBe(5000);
      process.env.LIVE_TRACKING_MAX_VEHICLES = 'not-a-number';
      expect(resolveLiveTrackingLimit()).toBe(1000);
      process.env.LIVE_TRACKING_MAX_VEHICLES = '250';
      expect(resolveLiveTrackingLimit()).toBe(250);

      const findMany = vi.fn().mockResolvedValue([]);
      const tx = { vehicle: { findMany } };
      const gps = new GpsService(
        {
          runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof tx) => Promise<unknown>) =>
            fn(tx),
          ),
        } as unknown as PrismaService,
        {} as EncryptionService,
        {} as EntitlementService,
        { record: vi.fn() } as unknown as AuditService,
        {} as TelemetryProcessorService,
      );

      const result = await gps.getLiveTracking(auth);
      expect(result).toEqual([]);
      expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ take: 250 }));
    } finally {
      if (prev === undefined) {
        delete process.env.LIVE_TRACKING_MAX_VEHICLES;
      } else {
        process.env.LIVE_TRACKING_MAX_VEHICLES = prev;
      }
    }
  });

  it('Pass 2: acceptInvitation blocks inactive subscriptions without claiming invitation', async () => {
    const entSvc = new EntitlementService({} as PrismaService);
    const tx = {
      subscription: {
        findUnique: vi.fn().mockResolvedValue({
          status: SubscriptionStatus.PAST_DUE,
          trialEndsAt: null,
        }),
      },
      organizationInvitation: { updateMany: vi.fn() },
      organizationMembership: { upsert: vi.fn() },
    };
    const orgSvc = new OrganizationsService(
      {
        findInvitationByTokenHash: vi.fn().mockResolvedValue({
          id: 'inv-past-due',
          organizationId: orgId,
          email: auth.email,
          roleId: 'role-1',
          roleCode: RoleCode.DISPATCHER,
          invitedById: userId,
          expiresAt: new Date(Date.now() + 60_000),
          acceptedAt: null,
        }),
        runInTenantTransaction: vi.fn((_o: string, fn: (t: typeof tx) => Promise<unknown>) => fn(tx)),
      } as unknown as PrismaService,
      {} as AuthService,
      { record: vi.fn() } as unknown as AuditService,
      entSvc,
      { hashOpaqueToken: vi.fn().mockReturnValue('d'.repeat(64)) } as unknown as EncryptionService,
    );

    await expect(orgSvc.acceptInvitation(auth, 'raw-token')).rejects.toThrow(ForbiddenException);
    expect(tx.organizationInvitation.updateMany).not.toHaveBeenCalled();
    expect(tx.organizationMembership.upsert).not.toHaveBeenCalled();
  });

  it('Pass 2: MaintenanceSweeperWorker dispatches export purge and registers all four repeatable schedulers', async () => {
    const purgeExpiredArtifacts = vi.fn().mockResolvedValue(3);
    const worker = new MaintenanceSweeperWorker(
      { getConfig: () => ({ workersEnabled: false }) } as unknown as RedisService,
      {
        listActiveOrganizationIdsBatch: vi.fn().mockResolvedValueOnce([orgId]),
      } as unknown as PrismaService,
      { createOrDeduplicate: vi.fn() } as unknown as AlertsService,
      { record: vi.fn() } as unknown as AuditService,
      { purgeExpiredArtifacts } as unknown as ReportExportJobsService,
    );

    const out = await worker.handleJob({ name: JOB_PURGE_EXPIRED_EXPORTS });
    expect(out).toEqual({ organizationsScanned: 1, purgedArtifacts: 3 });
    expect(purgeExpiredArtifacts).toHaveBeenCalledWith(orgId, expect.any(Date));

    const workerNoExports = new MaintenanceSweeperWorker(
      { getConfig: () => ({ workersEnabled: false }) } as unknown as RedisService,
      {} as PrismaService,
      { createOrDeduplicate: vi.fn() } as unknown as AlertsService,
      { record: vi.fn() } as unknown as AuditService,
    );
    await expect(workerNoExports.handleJob({ name: JOB_PURGE_EXPIRED_EXPORTS })).resolves.toEqual({
      organizationsScanned: 0,
      purgedArtifacts: 0,
    });

    const cfg = resolveQueueRuntimeConfig();
    expect(cfg.documentExpirySweeperCron).toBeTruthy();
    expect(cfg.exportPurgeCron).toBeTruthy();

    const upsertJobScheduler = vi.fn().mockResolvedValue(undefined);
    const queueSvc = new TelemetryQueueService(
      {} as PrismaService,
      { record: vi.fn() } as unknown as AuditService,
      {
        isConfigured: () => true,
        getConfig: () => ({
          driver: 'bullmq',
          redisUrl: 'redis://127.0.0.1:6379',
          concurrency: 2,
          offlineSweeperCron: '*/2 * * * *',
          webhookReceiptReaperCron: '*/15 * * * *',
          workersEnabled: true,
        }),
      } as unknown as RedisService,
    );
    vi.spyOn(
      queueSvc as unknown as {
        ensureQueuesInitialized: () => { sweeperQueue: { upsertJobScheduler: typeof upsertJobScheduler } };
      },
      'ensureQueuesInitialized',
    ).mockReturnValue({ sweeperQueue: { upsertJobScheduler } });

    await queueSvc.registerRepeatableSweepers();
    expect(upsertJobScheduler.mock.calls.map((call) => call[0])).toEqual([
      JOB_SWEEP_OFFLINE_DEVICES,
      JOB_PURGE_EXPIRED_RECEIPTS,
      JOB_SCAN_EXPIRING_DOCUMENTS,
      JOB_PURGE_EXPIRED_EXPORTS,
      JOB_DRAIN_AUDIT_OUTBOX,
    ]);
  });
});
