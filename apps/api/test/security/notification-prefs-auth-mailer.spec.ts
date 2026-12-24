import { JwtService } from '@nestjs/jwt';
import { UserStatus } from '@prisma/client';
import { AlertPriority, AuthContext, PermissionCode, Role } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { AuthService } from '../../src/auth/auth.service';
import { PasswordService } from '../../src/auth/password.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { MailerService } from '../../src/notifications/mailer.service';
import { meetsMinimumPriority, NotificationPreferencesService } from '../../src/notifications/notification-preferences.service';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('Wave 3: Notification Preferences & Auth Mailer Wiring (K-01 / K-02)', () => {
  const auth: AuthContext = {
    userId: '11111111-1111-4111-8111-111111111111',
    sessionId: '22222222-2222-4222-8222-222222222222',
    organizationId: '33333333-3333-4333-8333-333333333333',
    email: 'owner@acme.test',
    role: Role.ORG_OWNER,
    permissions: [PermissionCode.ORG_READ],
    isPlatformSuperAdmin: false,
  };
  const meta = { ipAddress: '127.0.0.1', userAgent: 'vitest' };

  it('K-02: returns default preferences inside tenant tx when no row exists', async () => {
    const findUnique = vi.fn().mockResolvedValue(null);
    const runInTenantTransaction = vi.fn((_orgId: string, fn: (tx: unknown) => Promise<unknown>) =>
      fn({ notificationPreference: { findUnique } }),
    );
    const service = new NotificationPreferencesService(
      { runInTenantTransaction } as unknown as PrismaService,
      { record: vi.fn() } as unknown as AuditService,
    );

    const prefs = await service.getPreferences(auth);
    expect(runInTenantTransaction).toHaveBeenCalledWith(auth.organizationId, expect.any(Function));
    expect(findUnique).toHaveBeenCalledWith({
      where: {
        organizationId_userId: {
          organizationId: auth.organizationId,
          userId: auth.userId,
        },
      },
    });
    expect(prefs).toEqual({
      inAppEnabled: true,
      emailEnabled: true,
      pushEnabled: false,
      minPriority: AlertPriority.MEDIUM,
      updatedAt: null,
    });
  });

  it('K-02: upserts preferences scoped to tenant+user and writes an audit entry in the same tx', async () => {
    const updatedAt = new Date('2026-12-16T12:00:00.000Z');
    const upsert = vi.fn().mockResolvedValue({
      id: 'pref-1',
      inAppEnabled: true,
      emailEnabled: false,
      pushEnabled: true,
      minPriority: AlertPriority.HIGH,
      updatedAt,
    });
    const tx = { notificationPreference: { upsert } };
    const runInTenantTransaction = vi.fn((_orgId: string, fn: (client: unknown) => Promise<unknown>) =>
      fn(tx),
    );
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const service = new NotificationPreferencesService(
      { runInTenantTransaction } as unknown as PrismaService,
      { record: auditRecord } as unknown as AuditService,
    );

    const saved = await service.updatePreferences(auth, {
      inAppEnabled: true,
      emailEnabled: false,
      pushEnabled: true,
      minPriority: AlertPriority.HIGH,
    });

    expect(saved).toEqual({
      inAppEnabled: true,
      emailEnabled: false,
      pushEnabled: true,
      minPriority: AlertPriority.HIGH,
      updatedAt: updatedAt.toISOString(),
    });
    expect(runInTenantTransaction).toHaveBeenCalledWith(auth.organizationId, expect.any(Function));
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId_userId: {
            organizationId: auth.organizationId,
            userId: auth.userId,
          },
        },
        create: expect.objectContaining({
          organizationId: auth.organizationId,
          userId: auth.userId,
          emailEnabled: false,
          pushEnabled: true,
          minPriority: AlertPriority.HIGH,
        }),
      }),
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'NOTIFICATION_PREFERENCES_UPDATED',
        resourceType: 'NotificationPreference',
        resourceId: 'pref-1',
      }),
      tx,
    );
  });

  it('K-01: sends email verification and password reset emails when MailerService is configured without returning raw tokens', async () => {
    const rawToken = 'a'.repeat(64);
    const tokenHash = 'b'.repeat(64);
    const authTokenCreate = vi.fn().mockResolvedValue({ id: 'tok-1' });
    const authTokenUpdateMany = vi.fn().mockResolvedValue({ count: 0 });
    const userFindUnique = vi.fn().mockResolvedValue({ id: auth.userId, status: UserStatus.ACTIVE });
    const sendMail = vi.fn().mockResolvedValue({ sent: true, status: 'sent', messageId: 'msg-1' });
    const mailer = {
      isConfigured: vi.fn().mockReturnValue(true),
      sendTransactionalEmail: sendMail,
    } as unknown as MailerService;

    const authClient = {
      authToken: { create: authTokenCreate, updateMany: authTokenUpdateMany },
      user: { findUnique: userFindUnique },
      $executeRaw: vi.fn().mockResolvedValue(1),
      $transaction: vi.fn(async (fn: (tx: unknown) => Promise<unknown>) => fn(authClient)),
    };

    const service = new AuthService(
      {
        getAuthClient: () => authClient,
      } as unknown as PrismaService,
      {} as PasswordService,
      {
        generateOpaqueToken: vi.fn().mockReturnValue(rawToken),
        hashOpaqueToken: vi.fn().mockReturnValue(tokenHash),
      } as unknown as EncryptionService,
      {} as JwtService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
      undefined,
      mailer,
    );

    const verifyRes = await service.requestEmailVerification(auth, meta);
    expect(verifyRes).toEqual({ issued: true });
    expect(JSON.stringify(verifyRes)).not.toContain(rawToken);
    expect(authTokenCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ tokenHash }),
      }),
    );
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: auth.email,
        subject: 'Verify your FleetOS email address',
      }),
    );

    const resetRes = await service.requestPasswordReset('  OWNER@acme.test ', meta);
    expect(resetRes).toEqual({ accepted: true });
    expect(JSON.stringify(resetRes)).not.toContain(rawToken);
    // Allow decoupled async SMTP handoff (AUDIT-NEW-05) to invoke mock mailer.
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'owner@acme.test',
        subject: 'FleetOS password reset request',
      }),
    );

    // Unknown user must still return accepted=true without creating token or sending email
    userFindUnique.mockResolvedValueOnce(null);
    sendMail.mockClear();
    authTokenCreate.mockClear();
    const missingRes = await service.requestPasswordReset('nobody@acme.test', meta);
    expect(missingRes).toEqual({ accepted: true });
    expect(authTokenCreate).not.toHaveBeenCalled();
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('K-01: skips email dispatch when SMTP is not configured', async () => {
    const authTokenCreate = vi.fn().mockResolvedValue({ id: 'tok-2' });
    const sendMail = vi.fn();
    const mailer = {
      isConfigured: vi.fn().mockReturnValue(false),
      sendTransactionalEmail: sendMail,
    } as unknown as MailerService;

    const service = new AuthService(
      {
        getAuthClient: () => ({
          authToken: { create: authTokenCreate },
          user: { findUnique: vi.fn() },
        }),
      } as unknown as PrismaService,
      {} as PasswordService,
      {
        generateOpaqueToken: vi.fn().mockReturnValue('c'.repeat(64)),
        hashOpaqueToken: vi.fn().mockReturnValue('d'.repeat(64)),
      } as unknown as EncryptionService,
      {} as JwtService,
      { record: vi.fn().mockResolvedValue(undefined) } as unknown as AuditService,
      undefined,
      mailer,
    );

    const res = await service.requestEmailVerification(auth, meta);
    expect(res).toEqual({ issued: true });
    expect(sendMail).not.toHaveBeenCalled();
  });

  it('K-02: meetsMinimumPriority enforces alert priority thresholds deterministically', () => {
    expect(meetsMinimumPriority(AlertPriority.LOW, AlertPriority.MEDIUM)).toBe(false);
    expect(meetsMinimumPriority(AlertPriority.MEDIUM, AlertPriority.MEDIUM)).toBe(true);
    expect(meetsMinimumPriority(AlertPriority.HIGH, AlertPriority.MEDIUM)).toBe(true);
    expect(meetsMinimumPriority(AlertPriority.CRITICAL, AlertPriority.HIGH)).toBe(true);
    expect(meetsMinimumPriority(AlertPriority.HIGH, AlertPriority.CRITICAL)).toBe(false);
  });
});
