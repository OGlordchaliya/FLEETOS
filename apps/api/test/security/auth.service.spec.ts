import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { MembershipStatus, OrganizationStatus, RoleCode, UserStatus } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { AuthService } from '../../src/auth/auth.service';
import { PasswordService } from '../../src/auth/password.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('AuthService Security Flows', () => {
  const passwordService = new PasswordService();
  const encryptionService = new EncryptionService(
    Buffer.from('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'hex'),
  );
  const jwtService = new JwtService();

  it('locks account after 5 consecutive failed logins and records audit event', async () => {
    const passwordHash = await passwordService.hash('CorrectPassword123!');
    const updateUser = vi.fn().mockResolvedValue({});
    const auditRecord = vi.fn().mockResolvedValue(undefined);

    const findUser = vi.fn().mockResolvedValue({
      id: 'user-1',
      email: 'owner@acme.com',
      passwordHash,
      status: UserStatus.ACTIVE,
      failedLoginAttempts: 4,
      lockedUntil: null,
      mfaEnabled: false,
      memberships: [{ organizationId: 'org-1', organization: { status: OrganizationStatus.ACTIVE } }],
    });
    const prisma = {
      user: {
        update: updateUser,
      },
      runInSystemAuthTransaction: vi.fn(
        (_purpose: string, fn: (tx: unknown) => Promise<unknown>) =>
          fn({ user: { findUnique: findUser } }),
      ),
    } as unknown as PrismaService;

    const authService = new AuthService(
      prisma,
      passwordService,
      encryptionService,
      jwtService,
      { record: auditRecord } as unknown as AuditService,
    );

    await expect(
      authService.login(
        { email: 'owner@acme.com', password: 'WrongPassword!' },
        { ipAddress: '127.0.0.1', userAgent: 'vitest' },
      ),
    ).rejects.toThrow(UnauthorizedException);

    expect(updateUser).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'user-1' },
        data: expect.objectContaining({
          failedLoginAttempts: 5,
          lockedUntil: expect.any(Date),
        }),
      }),
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'AUTH_ACCOUNT_LOCKED' }),
    );
  });

  it('returns MFA_REQUIRED challenge instead of session when MFA is enabled without totpCode', async () => {
    const passwordHash = await passwordService.hash('CorrectPassword123!');
    const findUser = vi.fn().mockResolvedValue({
      id: 'user-1',
      email: 'owner@acme.com',
      passwordHash,
      status: UserStatus.ACTIVE,
      failedLoginAttempts: 0,
      lockedUntil: null,
      mfaEnabled: true,
      mfaSecretEncrypted: 'encrypted',
      memberships: [
        {
          organizationId: 'org-1',
          status: MembershipStatus.ACTIVE,
          organization: { status: OrganizationStatus.ACTIVE },
          role: { code: RoleCode.ORG_OWNER, permissions: [] },
        },
      ],
    });
    const prisma = {
      runInSystemAuthTransaction: vi.fn(
        (_purpose: string, fn: (tx: unknown) => Promise<unknown>) =>
          fn({ user: { findUnique: findUser } }),
      ),
    } as unknown as PrismaService;

    const authService = new AuthService(
      prisma,
      passwordService,
      encryptionService,
      jwtService,
      { record: vi.fn() } as unknown as AuditService,
    );

    const outcome = await authService.login(
      { email: 'owner@acme.com', password: 'CorrectPassword123!' },
      { ipAddress: '127.0.0.1', userAgent: 'vitest' },
    );

    expect(outcome.status).toBe('MFA_REQUIRED');
    if (outcome.status === 'MFA_REQUIRED') {
      expect(outcome.mfaChallengeToken.length).toBeGreaterThan(20);
    }
  });

  it('revokes all user sessions when refresh token reuse is detected', async () => {
    const updateMany = vi.fn().mockResolvedValue({ count: 2 });
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const findSession = vi.fn().mockResolvedValue({
      id: 'old-session',
      userId: 'user-1',
      activeOrganizationId: 'org-1',
      revokedAt: new Date(Date.now() - 5000),
      expiresAt: new Date(Date.now() + 60_000),
      user: { status: UserStatus.ACTIVE },
      activeOrganization: { id: 'org-1' },
    });
    const prisma = {
      runInSystemAuthTransaction: vi.fn(
        (_purpose: string, fn: (tx: unknown) => Promise<unknown>) =>
          fn({ userSession: { findUnique: findSession, updateMany } }),
      ),
    } as unknown as PrismaService;

    const authService = new AuthService(
      prisma,
      passwordService,
      encryptionService,
      jwtService,
      { record: auditRecord } as unknown as AuditService,
    );

    await expect(
      authService.refresh('reused-refresh-token', { ipAddress: '127.0.0.1', userAgent: 'vitest' }),
    ).rejects.toThrow(UnauthorizedException);

    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: 'user-1', revokedAt: null },
      }),
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'AUTH_REFRESH_REUSE_DETECTED' }),
    );
  });

  it('rejects login when user is suspended', async () => {
    const findUser = vi.fn().mockResolvedValue({
      id: 'user-1',
      email: 'suspended@acme.com',
      passwordHash: 'hash',
      status: UserStatus.SUSPENDED,
      memberships: [],
    });
    const prisma = {
      runInSystemAuthTransaction: vi.fn(
        (_purpose: string, fn: (tx: unknown) => Promise<unknown>) =>
          fn({ user: { findUnique: findUser } }),
      ),
    } as unknown as PrismaService;

    const authService = new AuthService(
      prisma,
      passwordService,
      encryptionService,
      jwtService,
      { record: vi.fn() } as unknown as AuditService,
    );

    await expect(
      authService.login(
        { email: 'suspended@acme.com', password: 'any' },
        { ipAddress: null, userAgent: null },
      ),
    ).rejects.toThrow(ForbiddenException);
  });
});
