import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OrganizationStatus, RoleCode, UserStatus } from '@prisma/client';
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

    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: '11111111-1111-4111-8111-111111111111',
          email: 'owner@acme.com',
          passwordHash,
          status: UserStatus.ACTIVE,
          failedLoginAttempts: 4,
          lockedUntil: null,
          mfaEnabled: false,
        }),
        update: updateUser,
      },
      listUserActiveMemberships: vi.fn().mockResolvedValue([
        {
          organizationId: 'org-1',
          organization: {
            id: 'org-1',
            name: 'Acme',
            slug: 'acme',
            timezone: 'UTC',
            currency: 'USD',
            distanceUnit: 'KM',
            status: OrganizationStatus.ACTIVE,
          },
          roleCode: RoleCode.ORG_OWNER,
          permissionCodes: [],
        },
      ]),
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
        where: { id: '11111111-1111-4111-8111-111111111111' },
        data: expect.objectContaining({
          failedLoginAttempts: 5,
          lockedUntil: expect.any(Date),
        }),
      }),
    );
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'AUTH_ACCOUNT_LOCKED', organizationId: 'org-1' }),
    );
  });

  it('returns MFA_REQUIRED challenge instead of session when MFA is enabled without totpCode', async () => {
    const passwordHash = await passwordService.hash('CorrectPassword123!');
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: '11111111-1111-4111-8111-111111111111',
          email: 'owner@acme.com',
          passwordHash,
          status: UserStatus.ACTIVE,
          failedLoginAttempts: 0,
          lockedUntil: null,
          mfaEnabled: true,
          mfaSecretEncrypted: 'encrypted',
        }),
      },
      listUserActiveMemberships: vi.fn().mockResolvedValue([
        {
          organizationId: 'org-1',
          organization: {
            id: 'org-1',
            name: 'Acme',
            slug: 'acme',
            timezone: 'UTC',
            currency: 'USD',
            distanceUnit: 'KM',
            status: OrganizationStatus.ACTIVE,
          },
          roleCode: RoleCode.ORG_OWNER,
          permissionCodes: [],
        },
      ]),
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
    const revokeAllUserSessions = vi.fn().mockResolvedValue(2);
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const prisma = {
      findSessionByRefreshHash: vi.fn().mockResolvedValue({
        id: 'old-session',
        userId: 'user-1',
        activeOrganizationId: 'org-1',
        revokedAt: new Date(Date.now() - 5000),
        expiresAt: new Date(Date.now() + 60_000),
        user: {
          id: 'user-1',
          email: 'u@acme.com',
          fullName: 'User',
          phone: null,
          mfaEnabled: false,
          emailVerifiedAt: null,
          isPlatformSuperAdmin: false,
          status: UserStatus.ACTIVE,
        },
        activeOrganization: {
          id: 'org-1',
          name: 'Acme',
          slug: 'acme',
          timezone: 'UTC',
          currency: 'USD',
          distanceUnit: 'KM',
        },
      }),
      revokeAllUserSessions,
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

    expect(revokeAllUserSessions).toHaveBeenCalledWith('user-1');
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'AUTH_REFRESH_REUSE_DETECTED' }),
    );
  });

  it('rejects login when user is suspended', async () => {
    const prisma = {
      user: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'user-1',
          email: 'suspended@acme.com',
          passwordHash: 'hash',
          status: UserStatus.SUSPENDED,
        }),
      },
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
