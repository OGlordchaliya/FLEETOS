import { UnauthorizedException } from '@nestjs/common';
import type { LoginOutcome } from '@fleetos/shared-types';
import { JwtService } from '@nestjs/jwt';
import { PrismaClient } from '@prisma/client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { AuthService } from '../../src/auth/auth.service';
import { PasswordService } from '../../src/auth/password.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { PrismaService } from '../../src/prisma/prisma.service';

const RUN_DB_INTEGRATION = process.env.RUN_DB_INTEGRATION_TESTS === 'true';
const describeDb = RUN_DB_INTEGRATION ? describe : describe.skip;

describeDb('Phase G Live PostgreSQL Auth, Refresh Rotation, Reuse Detection & Session Management (G-04)', () => {
  let adminPrisma: PrismaClient;
  let dualPrisma: PrismaService;
  let authService: AuthService;
  let passwordService: PasswordService;
  let encryptionService: EncryptionService;

  const email = `phase-g-${Date.now()}@fleetos.test`;
  const createdUserIds: string[] = [];
  const createdOrgIds: string[] = [];

  beforeAll(async () => {
    const adminUrl = process.env.FLEETOS_ADMIN_DATABASE_URL?.trim();
    const appUrl = process.env.APP_DATABASE_URL?.trim();
    const authUrl = process.env.AUTH_DATABASE_URL?.trim();
    if (!adminUrl || !appUrl || !authUrl) {
      throw new Error('FLEETOS_ADMIN_DATABASE_URL, APP_DATABASE_URL, and AUTH_DATABASE_URL are required.');
    }

    adminPrisma = new PrismaClient({ datasources: { db: { url: adminUrl } } });
    dualPrisma = new PrismaService({ datasources: { db: { url: appUrl } } }, authUrl);
    await adminPrisma.$connect();
    await dualPrisma.onModuleInit();

    passwordService = new PasswordService();
    encryptionService = new EncryptionService(
      Buffer.from('abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789', 'hex'),
    );
    const jwtService = new JwtService();
    const auditService = new AuditService(dualPrisma);
    const entitlementService = new EntitlementService(dualPrisma);
    authService = new AuthService(
      dualPrisma,
      passwordService,
      encryptionService,
      jwtService,
      auditService,
      entitlementService,
    );
  });

  afterAll(async () => {
    if (adminPrisma) {
      if (createdOrgIds.length > 0) {
        await adminPrisma.organization.deleteMany({ where: { id: { in: createdOrgIds } } });
      }
      if (createdUserIds.length > 0) {
        await adminPrisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
      await adminPrisma.$disconnect();
    }
    if (dualPrisma) {
      await dualPrisma.onModuleDestroy();
    }
  });

  it('executes register -> login -> list sessions -> refresh rotation -> reuse detection -> logout-all on real PostgreSQL dual roles', async () => {
    const meta = { ipAddress: '127.0.0.1', userAgent: 'phase-g-ci' };

    const reg = await authService.register(
      {
        email,
        password: 'StrongPassword#2026!',
        fullName: 'Phase G Owner',
        organizationName: 'Phase G Transport Co',
        timezone: 'UTC',
      },
      meta,
    );
    expect(reg.status).toBe('AUTHENTICATED');
    if (reg.status !== 'AUTHENTICATED') throw new Error('Expected AUTHENTICATED');
    createdUserIds.push(reg.user.id);
    createdOrgIds.push(reg.activeOrganization.id);

    const login2 = await authService.login(
      { email, password: 'StrongPassword#2026!' },
      { ipAddress: '10.0.0.2', userAgent: 'phase-g-second-device' },
    );
    expect(login2.status).toBe('AUTHENTICATED');
    if (login2.status !== 'AUTHENTICATED') throw new Error('Expected AUTHENTICATED');

    const activeSessions = await dualPrisma.listUserActiveSessions(reg.user.id);
    expect(activeSessions.length).toBeGreaterThanOrEqual(2);

    // Refresh rotation replaces login2 token
    const rotated = await authService.refresh(login2.refreshToken, meta);
    expect(rotated.status).toBe('AUTHENTICATED');

    // Presenting old rotated refresh token MUST trigger reuse detection & revoke ALL sessions
    await expect(authService.refresh(login2.refreshToken, meta)).rejects.toThrow(
      UnauthorizedException,
    );

    const remainingAfterReuse = await dualPrisma.listUserActiveSessions(reg.user.id);
    expect(remainingAfterReuse).toHaveLength(0);

    // New login + explicit logoutAll
    const login3 = await authService.login({ email, password: 'StrongPassword#2026!' }, meta);
    expect(login3.status).toBe('AUTHENTICATED');
    if (login3.status !== 'AUTHENTICATED') throw new Error('Expected AUTHENTICATED');
    const sessionRow = (await dualPrisma.listUserActiveSessions(reg.user.id))[0]!;
    const out = await authService.logoutAll(
      {
        userId: reg.user.id,
        sessionId: sessionRow.id,
        organizationId: reg.activeOrganization.id,
        email,
        role: login3.role,
        permissions: login3.permissions,
        isPlatformSuperAdmin: false,
      },
      meta,
    );
    expect(out.revokedCount).toBeGreaterThanOrEqual(1);
    expect(await dualPrisma.listUserActiveSessions(reg.user.id)).toHaveLength(0);

    // G-04: Verify cross-org switch rejects non-member target org on real PostgreSQL
    const login4 = await authService.login({ email, password: 'StrongPassword#2026!' }, meta);
    if (login4.status !== 'AUTHENTICATED') throw new Error('Expected AUTHENTICATED');
    const session4 = (await dualPrisma.listUserActiveSessions(reg.user.id))[0]!;
    const switchedToFakeOrg = await dualPrisma.switchUserSessionOrganization(
      session4.id,
      reg.user.id,
      '99999999-9999-4999-8999-999999999999',
    );
    expect(switchedToFakeOrg).toBe(false);

    // G-04: fn_auth_find_invitation_by_token_hash returns the row by hash; callers enforce expiresAt > NOW()
    const expiredTokenHash = encryptionService.hashOpaqueToken(`expired-invite-${Date.now()}`);
    const ownerRole = await adminPrisma.role.findFirstOrThrow();
    await adminPrisma.organizationInvitation.create({
      data: {
        organizationId: reg.activeOrganization.id,
        email: 'expired-member@phase-g.test',
        roleId: ownerRole.id,
        tokenHash: expiredTokenHash,
        invitedById: reg.user.id,
        expiresAt: new Date(Date.now() - 3600 * 1000),
      },
    });
    const foundExpired = await dualPrisma.findInvitationByTokenHash(expiredTokenHash);
    expect(foundExpired).not.toBeNull();
    expect(foundExpired?.organizationId).toBe(reg.activeOrganization.id);
    expect(foundExpired?.expiresAt.getTime()).toBeLessThan(Date.now());

    // AUDIT-NEW-27: Concurrent password-reset requests for the same user must leave ONLY ONE unused reset token active.
    await Promise.all([
      authService.requestPasswordReset(email, meta),
      authService.requestPasswordReset(email, meta),
    ]);
    const activeResetTokens = await adminPrisma.authToken.findMany({
      where: {
        userId: reg.user.id,
        type: 'PASSWORD_RESET',
        usedAt: null,
      },
    });
    expect(activeResetTokens).toHaveLength(1);

    // AUDIT-NEW-01: Concurrent single-use password-reset token replay must allow EXACTLY 1 of 2 requests.
    const rawResetToken = encryptionService.generateOpaqueToken(32);
    const resetHash = encryptionService.hashOpaqueToken(rawResetToken);
    await adminPrisma.authToken.create({
      data: {
        userId: reg.user.id,
        type: 'PASSWORD_RESET',
        tokenHash: resetHash,
        expiresAt: new Date(Date.now() + 3600 * 1000),
      },
    });
    const concurrentReset = await Promise.allSettled([
      authService.confirmPasswordReset(rawResetToken, 'ConcurrentPass#2026A!', meta),
      authService.confirmPasswordReset(rawResetToken, 'ConcurrentPass#2026B!', meta),
    ]);
    const fulfilledCount = concurrentReset.filter((r) => r.status === 'fulfilled').length;
    const rejectedCount = concurrentReset.filter((r) => r.status === 'rejected').length;
    expect(fulfilledCount).toBe(1);
    expect(rejectedCount).toBe(1);
    const remainingResetTokens = await adminPrisma.authToken.findMany({
      where: {
        userId: reg.user.id,
        type: 'PASSWORD_RESET',
        usedAt: null,
      },
    });
    expect(remainingResetTokens).toHaveLength(0);

    // AUDIT-NEW-25: Concurrent /auth/refresh race with identical token MUST allow <=1 and revoke ALL sessions on contention.
    // Either ConcurrentPass#2026A! or ConcurrentPass#2026B! may win the concurrent reset race above.
    let login5: LoginOutcome;
    try {
      login5 = await authService.login({ email, password: 'ConcurrentPass#2026A!' }, meta);
    } catch {
      login5 = await authService.login({ email, password: 'ConcurrentPass#2026B!' }, meta);
    }
    expect(login5.status).toBe('AUTHENTICATED');
    if (login5.status !== 'AUTHENTICATED') throw new Error('Expected AUTHENTICATED');
    const concurrentRefresh = await Promise.allSettled([
      authService.refresh(login5.refreshToken, meta),
      authService.refresh(login5.refreshToken, meta),
    ]);
    const refreshSuccess = concurrentRefresh.filter((r) => r.status === 'fulfilled').length;
    const refreshRejected = concurrentRefresh.filter((r) => r.status === 'rejected').length;
    expect(refreshSuccess).toBe(1);
    expect(refreshRejected).toBe(1);
    expect(await dualPrisma.listUserActiveSessions(reg.user.id)).toHaveLength(0);
  });
});
