import { JwtService } from '@nestjs/jwt';
import { AuthContext, PermissionCode, Role } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { AuthService } from '../../src/auth/auth.service';
import { PasswordService } from '../../src/auth/password.service';
import { EncryptionService } from '../../src/common/crypto/encryption.service';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('AuthService Session Inventory & Logout-All (G-01 / G-02)', () => {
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

  it('lists active sessions scoped strictly to auth.userId and tags isCurrent cleanly', async () => {
    const listMock = vi.fn().mockResolvedValue([
      {
        id: auth.sessionId,
        activeOrganizationId: auth.organizationId,
        organizationName: 'Acme Fleet',
        ipAddress: '127.0.0.1',
        userAgent: 'Edge/130',
        createdAt: new Date('2026-12-15T10:00:00.000Z'),
        expiresAt: new Date('2026-12-22T10:00:00.000Z'),
      },
      {
        id: '44444444-4444-4444-8444-444444444444',
        activeOrganizationId: auth.organizationId,
        organizationName: 'Acme Fleet',
        ipAddress: '10.0.0.5',
        userAgent: 'Mobile/1.0',
        createdAt: new Date('2026-12-14T10:00:00.000Z'),
        expiresAt: new Date('2026-12-21T10:00:00.000Z'),
      },
    ]);
    const service = new AuthService(
      { listUserActiveSessions: listMock } as unknown as PrismaService,
      {} as PasswordService,
      {} as EncryptionService,
      {} as JwtService,
      { record: vi.fn() } as unknown as AuditService,
    );

    const sessions = await service.listSessions(auth);
    expect(listMock).toHaveBeenCalledWith(auth.userId);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]!.isCurrent).toBe(true);
    expect(sessions[1]!.isCurrent).toBe(false);
    expect(JSON.stringify(sessions)).not.toContain('refreshTokenHash');
  });

  it('revokes all sessions on logoutAll and records AUTH_LOGOUT_ALL audit event', async () => {
    const revokeAllMock = vi.fn().mockResolvedValue(3);
    const auditRecord = vi.fn().mockResolvedValue(undefined);
    const service = new AuthService(
      { revokeAllUserSessions: revokeAllMock } as unknown as PrismaService,
      {} as PasswordService,
      {} as EncryptionService,
      {} as JwtService,
      { record: auditRecord } as unknown as AuditService,
    );

    const result = await service.logoutAll(auth, meta);
    expect(result).toEqual({ revokedCount: 3 });
    expect(revokeAllMock).toHaveBeenCalledWith(auth.userId);
    expect(auditRecord).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'AUTH_LOGOUT_ALL', actorUserId: auth.userId }),
    );
  });

  it('passes auth.userId when revoking one session so another user cannot be revoked', async () => {
    const revokeMock = vi.fn().mockResolvedValue(0);
    const auditRecord = vi.fn();
    const service = new AuthService(
      { revokeUserSession: revokeMock } as unknown as PrismaService,
      {} as PasswordService,
      {} as EncryptionService,
      {} as JwtService,
      { record: auditRecord } as unknown as AuditService,
    );

    const res = await service.revokeSessionById(auth, '99999999-9999-4999-8999-999999999999', meta);
    expect(revokeMock).toHaveBeenCalledWith('99999999-9999-4999-8999-999999999999', auth.userId);
    expect(res).toEqual({ revoked: false });
    expect(auditRecord).not.toHaveBeenCalled();
  });
});
