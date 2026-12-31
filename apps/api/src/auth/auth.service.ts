import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  AuthTokenType,
  MembershipStatus,
  OrganizationStatus,
  RoleCode,
  UserStatus,
} from '@prisma/client';
import {
  AuthContext,
  getPermissionsForRole,
  LoginOutcome,
  MembershipSummary,
  MfaSetupResponse,
  OrganizationSummary,
  PermissionCode,
  Role,
  UserSessionView,
  UserSummary,
} from '@fleetos/shared-types';
import { AuditService } from '../audit/audit.service';
import { getSecurityConfig } from '../common/config/security.config';
import { EncryptionService } from '../common/crypto/encryption.service';
import { EntitlementService } from '../entitlements/entitlement.service';
import { MailerService } from '../notifications/mailer.service';
import { PrismaService } from '../prisma/prisma.service';
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';
import type { VerifiedJwtClaims } from '../security/types/authenticated-request.type';
import { LoginDto, RegisterDto } from './dto/auth.dto';
import { PasswordService } from './password.service';

export interface RequestClientMeta {
  ipAddress: string | null;
  userAgent: string | null;
}

export interface AuthMeResponse {
  user: UserSummary;
  activeOrganization: OrganizationSummary;
  role: Role;
  permissions: readonly PermissionCode[];
  memberships: MembershipSummary[];
}

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;

function slugifyOrganizationName(name: string): string {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base.length >= 2 ? base : 'fleet-org';
}

export function assertValidIanaTimezone(rawTimezone: string): string {
  const tz = rawTimezone.trim();
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return tz;
  } catch {
    throw new BadRequestException(`Unsupported or invalid timezone identifier: ${rawTimezone}`);
  }
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly encryptionService: EncryptionService,
    private readonly jwtService: JwtService,
    private readonly auditService: AuditService,
    @Optional() private readonly entitlementService?: EntitlementService,
    @Optional() private readonly mailerService?: MailerService,
  ) {}

  private get authDb() {
    return typeof this.prisma.getAuthClient === 'function'
      ? this.prisma.getAuthClient()
      : this.prisma;
  }

  async register(dto: RegisterDto, meta: RequestClientMeta): Promise<LoginOutcome> {
    const normalizedEmail = dto.email.trim().toLowerCase();

    const existingUser = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    });
    if (existingUser) {
      throw new ConflictException('An account with that email already exists.');
    }

    const passwordHash = await this.passwordService.hash(dto.password);
    const baseSlug = slugifyOrganizationName(dto.organizationName);
    const slugSuffix = this.encryptionService.generateOpaqueToken(4).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 6);
    const slug = `${baseSlug}-${slugSuffix}`;
    const security = getSecurityConfig();

    const rawRefreshToken = this.encryptionService.generateOpaqueToken();
    const refreshTokenHash = this.encryptionService.hashOpaqueToken(rawRefreshToken);
    const refreshExpiresAt = new Date(Date.now() + security.jwtRefreshTtlDays * 86400 * 1000);

    const created = await this.prisma.$transaction(async (tx) => {
      let ownerRole = await tx.role.findUnique({
        where: { code: RoleCode.ORG_OWNER },
        select: { id: true, code: true },
      });
      if (!ownerRole) {
        ownerRole = await tx.role.create({
          data: {
            code: RoleCode.ORG_OWNER,
            name: 'Organization Owner',
            description: 'Full administrative and operational control of an organization.',
            isSystem: true,
          },
          select: { id: true, code: true },
        });
      }

      const user = await tx.user.create({
        data: {
          email: normalizedEmail,
          passwordHash,
          fullName: dto.fullName.trim(),
          phone: dto.phone?.trim() ?? null,
          status: UserStatus.ACTIVE,
          lastLoginAt: new Date(),
        },
      });

      const resolvedTimezone = dto.timezone?.trim()
        ? assertValidIanaTimezone(dto.timezone)
        : 'UTC';
      const resolvedCurrency = dto.currency?.trim() ? dto.currency.trim().toUpperCase() : 'USD';
      const resolvedCountry = dto.countryCode?.trim() ? dto.countryCode.trim().toUpperCase() : null;

      const organization = await tx.organization.create({
        data: {
          name: dto.organizationName.trim(),
          slug,
          timezone: resolvedTimezone,
          currency: resolvedCurrency,
          distanceUnit: dto.distanceUnit ?? 'KM',
          countryCode: resolvedCountry,
          contactEmail: normalizedEmail,
          contactPhone: dto.phone?.trim() ?? null,
          fleetSizeTarget: dto.fleetSizeTarget ?? null,
          status: OrganizationStatus.TRIAL,
        },
      });

      if (typeof tx.$executeRaw === 'function') {
        await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${organization.id}, true)`;
      }

      if (this.entitlementService) {
        await this.entitlementService.createDefaultTrialSubscription(organization.id, tx);
      }

      await tx.organizationMembership.create({
        data: {
          organizationId: organization.id,
          userId: user.id,
          roleId: ownerRole.id,
          status: MembershipStatus.ACTIVE,
        },
      });

      const session = await tx.userSession.create({
        data: {
          userId: user.id,
          activeOrganizationId: organization.id,
          refreshTokenHash,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          expiresAt: refreshExpiresAt,
        },
      });

      await this.auditService.record(
        {
          organizationId: organization.id,
          actorUserId: user.id,
          action: 'AUTH_REGISTER',
          resourceType: 'User',
          resourceId: user.id,
          metadata: { organizationSlug: organization.slug },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return { user, organization, session };
    });

    const role = Role.ORG_OWNER;
    const permissions = getPermissionsForRole(role);
    const accessToken = await this.signAccessToken({
      sub: created.user.id,
      sid: created.session.id,
      orgId: created.organization.id,
      email: created.user.email,
      isSuperAdmin: created.user.isPlatformSuperAdmin,
      tokenType: 'access',
    });

    return {
      status: 'AUTHENTICATED',
      accessToken,
      refreshToken: rawRefreshToken,
      expiresInSeconds: security.jwtAccessTtlSeconds,
      user: this.toUserSummary(created.user),
      activeOrganization: this.toOrganizationSummary(created.organization),
      role,
      permissions,
    };
  }

  async login(dto: LoginDto, meta: RequestClientMeta): Promise<LoginOutcome> {
    const normalizedEmail = dto.email.trim().toLowerCase();
    const user = await this.authDb.user.findUnique({
      where: { email: normalizedEmail },
    });

    if (!user) {
      throw new UnauthorizedException('Invalid email or password.');
    }

    if (user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException('Account is suspended or inactive.');
    }

    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new ForbiddenException({
        code: 'ACCOUNT_LOCKED',
        message: 'Account temporarily locked due to repeated failed login attempts.',
      });
    }

    const memberships = await this.prisma.listUserActiveMemberships(user.id);

    const passwordValid = await this.passwordService.verify(user.passwordHash, dto.password);
    if (!passwordValid) {
      const nextAttempts = user.failedLoginAttempts + 1;
      const shouldLock = nextAttempts >= MAX_FAILED_ATTEMPTS;
      await this.authDb.user.update({
        where: { id: user.id },
        data: {
          failedLoginAttempts: nextAttempts,
          lockedUntil: shouldLock
            ? new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000)
            : null,
        },
      });
      await this.auditService.record({
        organizationId: memberships[0]?.organizationId ?? null,
        actorUserId: user.id,
        action: shouldLock ? 'AUTH_ACCOUNT_LOCKED' : 'AUTH_LOGIN_FAILED',
        resourceType: 'User',
        resourceId: user.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      throw new UnauthorizedException('Invalid email or password.');
    }

    if (user.mfaEnabled) {
      if (!dto.totpCode) {
        const challengeToken = await this.jwtService.signAsync(
          { sub: user.id, purpose: 'mfa_challenge' },
          { secret: getSecurityConfig().jwtAccessSecret, expiresIn: '5m' },
        );
        return {
          status: 'MFA_REQUIRED',
          mfaChallengeToken: challengeToken,
        };
      }

      if (!user.mfaSecretEncrypted) {
        throw new UnauthorizedException('MFA configuration missing.');
      }

      const secret = this.encryptionService.decryptSecret(user.mfaSecretEncrypted, user.id);
      if (!this.encryptionService.verifyTotpCode(secret, dto.totpCode)) {
        await this.auditService.record({
          organizationId: memberships[0]?.organizationId ?? null,
          actorUserId: user.id,
          action: 'AUTH_MFA_FAILED',
          resourceType: 'User',
          resourceId: user.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        });
        throw new UnauthorizedException('Invalid multi-factor authentication code.');
      }
    }

    const activeMembership = memberships.find(
      (m) => m.organization.status !== OrganizationStatus.SUSPENDED,
    );
    if (!activeMembership) {
      throw new ForbiddenException('No active organization membership found for this account.');
    }

    const security = getSecurityConfig();
    const rawRefreshToken = this.encryptionService.generateOpaqueToken();
    const refreshTokenHash = this.encryptionService.hashOpaqueToken(rawRefreshToken);
    const refreshExpiresAt = new Date(Date.now() + security.jwtRefreshTtlDays * 86400 * 1000);

    const session = await this.prisma.runInTenantTransaction(
      activeMembership.organizationId,
      async (tx) => {
        await tx.user.update({
          where: { id: user.id },
          data: {
            failedLoginAttempts: 0,
            lockedUntil: null,
            lastLoginAt: new Date(),
          },
        });

      const createdSession = await tx.userSession.create({
        data: {
          userId: user.id,
          activeOrganizationId: activeMembership.organizationId,
          refreshTokenHash,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
          expiresAt: refreshExpiresAt,
        },
      });

      await this.auditService.record(
        {
          organizationId: activeMembership.organizationId,
          actorUserId: user.id,
          action: 'AUTH_LOGIN_SUCCESS',
          resourceType: 'UserSession',
          resourceId: createdSession.id,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return createdSession;
    });

    const role = activeMembership.roleCode as unknown as Role;
    const dbPermissions = activeMembership.permissionCodes as PermissionCode[];
    const permissions = dbPermissions.length > 0 ? dbPermissions : getPermissionsForRole(role);

    const accessToken = await this.signAccessToken({
      sub: user.id,
      sid: session.id,
      orgId: activeMembership.organizationId,
      email: user.email,
      isSuperAdmin: user.isPlatformSuperAdmin,
      tokenType: 'access',
    });

    return {
      status: 'AUTHENTICATED',
      accessToken,
      refreshToken: rawRefreshToken,
      expiresInSeconds: security.jwtAccessTtlSeconds,
      user: this.toUserSummary(user),
      activeOrganization: this.toOrganizationSummary(activeMembership.organization),
      role,
      permissions,
    };
  }

  async refresh(rawRefreshToken: string, meta: RequestClientMeta): Promise<LoginOutcome> {
    if (!rawRefreshToken) {
      throw new UnauthorizedException('Missing refresh token.');
    }

    const tokenHash = this.encryptionService.hashOpaqueToken(rawRefreshToken);
    const existingSession = await this.prisma.findSessionByRefreshHash(tokenHash);

    if (!existingSession) {
      throw new UnauthorizedException('Invalid refresh session.');
    }

    // Reuse detection: if an already-rotated session token is presented again, revoke all sessions for this user.
    if (existingSession.revokedAt !== null) {
      await this.prisma.revokeAllUserSessions(existingSession.userId);
      await this.auditService.record({
        organizationId: existingSession.activeOrganizationId,
        actorUserId: existingSession.userId,
        action: 'AUTH_REFRESH_REUSE_DETECTED',
        resourceType: 'UserSession',
        resourceId: existingSession.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      throw new UnauthorizedException('Refresh token reuse detected. All sessions revoked.');
    }

    if (
      existingSession.expiresAt <= new Date() ||
      existingSession.user.status !== UserStatus.ACTIVE
    ) {
      throw new UnauthorizedException('Refresh session has expired.');
    }

    const membership = await this.prisma.runInTenantTransaction(
      existingSession.activeOrganizationId,
      (tx) =>
        tx.organizationMembership.findUnique({
          where: {
            organizationId_userId: {
              organizationId: existingSession.activeOrganizationId,
              userId: existingSession.userId,
            },
          },
          select: {
            status: true,
            organization: {
              select: { status: true },
            },
            role: {
              include: {
                permissions: { include: { permission: true } },
              },
            },
          },
        }),
    );

    if (
      !membership ||
      membership.status !== MembershipStatus.ACTIVE ||
      membership.organization.status === OrganizationStatus.SUSPENDED
    ) {
      throw new ForbiddenException('Organization membership is no longer active.');
    }

    const security = getSecurityConfig();
    const nextRawRefreshToken = this.encryptionService.generateOpaqueToken();
    const nextHash = this.encryptionService.hashOpaqueToken(nextRawRefreshToken);
    const nextExpiresAt = new Date(Date.now() + security.jwtRefreshTtlDays * 86400 * 1000);
    const now = new Date();

    const rotationResult = await this.prisma.runInTenantTransaction(
      existingSession.activeOrganizationId,
      async (tx) => {
        // Atomic single-use session claim closes concurrent /auth/refresh CWE-362 race conditions.
        const claimed = await tx.userSession.updateMany({
          where: {
            id: existingSession.id,
            revokedAt: null,
            expiresAt: { gt: now },
          },
          data: { revokedAt: now },
        });
        if (claimed.count !== 1) {
          return { reuseRaceDetected: true as const, nextSession: null };
        }

        const nextSession = await tx.userSession.create({
          data: {
            userId: existingSession.userId,
            activeOrganizationId: existingSession.activeOrganizationId,
            refreshTokenHash: nextHash,
            ipAddress: meta.ipAddress,
            userAgent: meta.userAgent,
            expiresAt: nextExpiresAt,
          },
        });

        await tx.userSession.update({
          where: { id: existingSession.id },
          data: { replacedBySessionId: nextSession.id },
        });

        return { reuseRaceDetected: false as const, nextSession };
      },
    );

    if (rotationResult.reuseRaceDetected || !rotationResult.nextSession) {
      await this.prisma.revokeAllUserSessions(existingSession.userId);
      await this.auditService.record({
        organizationId: existingSession.activeOrganizationId,
        actorUserId: existingSession.userId,
        action: 'AUTH_REFRESH_REUSE_DETECTED',
        resourceType: 'UserSession',
        resourceId: existingSession.id,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
      throw new UnauthorizedException('Refresh token reuse detected. All sessions revoked.');
    }

    const rotatedSession = rotationResult.nextSession;

    const role = membership.role.code as unknown as Role;
    const dbPermissions = membership.role.permissions.map(
      (rp) => rp.permission.code as PermissionCode,
    );
    const permissions = dbPermissions.length > 0 ? dbPermissions : getPermissionsForRole(role);

    const accessToken = await this.signAccessToken({
      sub: existingSession.user.id,
      sid: rotatedSession.id,
      orgId: existingSession.activeOrganizationId,
      email: existingSession.user.email,
      isSuperAdmin: existingSession.user.isPlatformSuperAdmin,
      tokenType: 'access',
    });

    return {
      status: 'AUTHENTICATED',
      accessToken,
      refreshToken: nextRawRefreshToken,
      expiresInSeconds: security.jwtAccessTtlSeconds,
      user: this.toUserSummary(existingSession.user),
      activeOrganization: this.toOrganizationSummary(existingSession.activeOrganization),
      role,
      permissions,
    };
  }

  async logout(auth: AuthContext, meta: RequestClientMeta): Promise<void> {
    await this.prisma.revokeUserSession(auth.sessionId, auth.userId);

    await this.auditService.record({
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'AUTH_LOGOUT',
      resourceType: 'UserSession',
      resourceId: auth.sessionId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
  }

  async logoutAll(
    auth: AuthContext,
    meta: RequestClientMeta,
  ): Promise<{ revokedCount: number }> {
    const revokedCount = await this.prisma.revokeAllUserSessions(auth.userId);

    await this.auditService.record({
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'AUTH_LOGOUT_ALL',
      resourceType: 'User',
      resourceId: auth.userId,
      metadata: { revokedCount },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { revokedCount };
  }

  async listSessions(auth: AuthContext): Promise<UserSessionView[]> {
    const rows = await this.prisma.listUserActiveSessions(auth.userId);
    return rows.map((row) => ({
      id: row.id,
      activeOrganizationId: row.activeOrganizationId,
      organizationName: row.organizationName,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      isCurrent: row.id === auth.sessionId,
    }));
  }

  async revokeSessionById(
    auth: AuthContext,
    targetSessionId: string,
    meta: RequestClientMeta,
  ): Promise<{ revoked: boolean }> {
    // SQL function enforces WHERE id = targetSessionId AND user_id = auth.userId (cannot revoke other users' sessions).
    const revokedCount = await this.prisma.revokeUserSession(targetSessionId, auth.userId);
    if (revokedCount > 0) {
      await this.auditService.record({
        organizationId: auth.organizationId,
        actorUserId: auth.userId,
        action: 'AUTH_SESSION_REVOKED',
        resourceType: 'UserSession',
        resourceId: targetSessionId,
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      });
    }
    return { revoked: revokedCount > 0 };
  }

  async setupMfa(auth: AuthContext): Promise<MfaSetupResponse> {
    const secret = this.encryptionService.generateTotpSecret();
    const encrypted = this.encryptionService.encryptSecret(secret, auth.userId);

    await this.authDb.user.update({
      where: { id: auth.userId },
      data: {
        mfaSecretEncrypted: encrypted,
      },
    });

    return {
      otpauthUri: this.encryptionService.buildOtpAuthUri(auth.email, 'FleetOS', secret),
      manualEntryKey: secret,
    };
  }

  async enableMfa(
    auth: AuthContext,
    totpCode: string,
    meta: RequestClientMeta,
  ): Promise<{ mfaEnabled: boolean }> {
    const user = await this.authDb.user.findUnique({
      where: { id: auth.userId },
      select: { id: true, mfaSecretEncrypted: true },
    });
    if (!user?.mfaSecretEncrypted) {
      throw new BadRequestException('Initialize MFA setup before verifying.');
    }

    const secret = this.encryptionService.decryptSecret(user.mfaSecretEncrypted, user.id);
    if (!this.encryptionService.verifyTotpCode(secret, totpCode)) {
      throw new BadRequestException('Invalid verification code.');
    }

    await this.authDb.user.update({
      where: { id: auth.userId },
      data: { mfaEnabled: true },
    });

    await this.auditService.record({
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'AUTH_MFA_ENABLED',
      resourceType: 'User',
      resourceId: auth.userId,
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return { mfaEnabled: true };
  }

  async requestEmailVerification(auth: AuthContext, meta: RequestClientMeta): Promise<{ issued: boolean }> {
    const rawToken = this.encryptionService.generateOpaqueToken(32);
    const tokenHash = this.encryptionService.hashOpaqueToken(rawToken);
    await this.authDb.authToken.create({
      data: {
        userId: auth.userId,
        type: AuthTokenType.EMAIL_VERIFICATION,
        tokenHash,
        expiresAt: new Date(Date.now() + 24 * 3600 * 1000),
      },
    });
    await this.auditService.record({
      organizationId: auth.organizationId,
      actorUserId: auth.userId,
      action: 'AUTH_EMAIL_VERIFICATION_REQUESTED',
      resourceType: 'AuthToken',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });
    if (this.mailerService?.isConfigured()) {
      await this.mailerService.sendTransactionalEmail({
        to: auth.email,
        subject: 'Verify your FleetOS email address',
        textBody: `Use this single-use token to verify your email address (valid 24 hours): ${rawToken}`,
      });
    }
    return { issued: true };
  }

  async confirmEmailVerification(rawToken: string, meta: RequestClientMeta): Promise<{ verified: boolean }> {
    const tokenHash = this.encryptionService.hashOpaqueToken(rawToken.trim());
    const record = await this.authDb.authToken.findUnique({
      where: { tokenHash },
    });

    if (
      !record ||
      record.type !== AuthTokenType.EMAIL_VERIFICATION ||
      record.usedAt !== null ||
      record.expiresAt <= new Date()
    ) {
      throw new BadRequestException('Invalid or expired verification token.');
    }

    await this.authDb.$transaction(async (tx) => {
      // Atomic single-use token claim prevents concurrent email-verification replay (AUDIT-NEW-01).
      const consumed = await tx.authToken.updateMany({
        where: {
          id: record.id,
          type: AuthTokenType.EMAIL_VERIFICATION,
          usedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { usedAt: new Date() },
      });
      if (consumed.count !== 1) {
        throw new BadRequestException('Invalid or expired verification token.');
      }
      await tx.user.update({
        where: { id: record.userId },
        data: { emailVerifiedAt: new Date() },
      });
      await this.auditService.record(
        {
          organizationId: null,
          actorUserId: record.userId,
          action: 'AUTH_EMAIL_VERIFIED',
          resourceType: 'User',
          resourceId: record.userId,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );
    });

    return { verified: true };
  }

  async requestPasswordReset(email: string, meta: RequestClientMeta): Promise<{ accepted: boolean }> {
    const normalizedEmail = email.trim().toLowerCase();
    const user = await this.authDb.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true, status: true },
    });

    // Always return accepted=true to prevent account enumeration.
    if (!user || user.status !== UserStatus.ACTIVE) {
      return { accepted: true };
    }

    const rawToken = this.encryptionService.generateOpaqueToken(32);
    const tokenHash = this.encryptionService.hashOpaqueToken(rawToken);
    const issuedAt = new Date();
    const expiresAt = new Date(issuedAt.getTime() + 60 * 60 * 1000);

    await this.authDb.$transaction(async (tx) => {
      // Lock the user row to serialize concurrent password-reset issuances so only one unused token remains active.
      if (typeof tx.$executeRaw === 'function') {
        await tx.$executeRaw`SELECT id FROM "users" WHERE id = ${user.id}::uuid FOR UPDATE`;
      }
      await tx.authToken.updateMany({
        where: {
          userId: user.id,
          type: AuthTokenType.PASSWORD_RESET,
          usedAt: null,
        },
        data: { usedAt: issuedAt },
      });
      await tx.authToken.create({
        data: {
          userId: user.id,
          type: AuthTokenType.PASSWORD_RESET,
          tokenHash,
          expiresAt,
        },
      });
      await this.auditService.record(
        {
          organizationId: null,
          actorUserId: user.id,
          action: 'AUTH_PASSWORD_RESET_REQUESTED',
          resourceType: 'AuthToken',
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );
    });

    // Decouple SMTP latency from HTTP response path to prevent timing-based account enumeration (AUDIT-NEW-05).
    if (this.mailerService?.isConfigured()) {
      const mailer = this.mailerService;
      void mailer
        .sendTransactionalEmail({
          to: normalizedEmail,
          subject: 'FleetOS password reset request',
          textBody: `Use this single-use token to reset your password (valid 1 hour): ${rawToken}`,
        })
        .catch((err) => {
          this.logger.warn(
            `Password reset email dispatch failed: ${sanitizeConnectionErrorMessage(err)}`,
          );
        });
    }

    return { accepted: true };
  }

  async confirmPasswordReset(
    rawToken: string,
    newPassword: string,
    meta: RequestClientMeta,
  ): Promise<{ reset: boolean }> {
    const tokenHash = this.encryptionService.hashOpaqueToken(rawToken.trim());
    const record = await this.authDb.authToken.findUnique({
      where: { tokenHash },
    });

    if (
      !record ||
      record.type !== AuthTokenType.PASSWORD_RESET ||
      record.usedAt !== null ||
      record.expiresAt <= new Date()
    ) {
      throw new BadRequestException('Invalid or expired password reset token.');
    }

    const newHash = await this.passwordService.hash(newPassword);

    await this.authDb.$transaction(async (tx) => {
      if (typeof tx.$executeRaw === 'function') {
        await tx.$executeRaw`SELECT id FROM "users" WHERE id = ${record.userId}::uuid FOR UPDATE`;
      }
      // Atomic single-use token claim prevents concurrent password-reset replay (AUDIT-NEW-01).
      const consumed = await tx.authToken.updateMany({
        where: {
          id: record.id,
          type: AuthTokenType.PASSWORD_RESET,
          usedAt: null,
          expiresAt: { gt: new Date() },
        },
        data: { usedAt: new Date() },
      });
      if (consumed.count !== 1) {
        throw new BadRequestException('Invalid or expired password reset token.');
      }
      await tx.authToken.updateMany({
        where: {
          userId: record.userId,
          type: AuthTokenType.PASSWORD_RESET,
          usedAt: null,
          id: { not: record.id },
        },
        data: { usedAt: new Date() },
      });
      await tx.user.update({
        where: { id: record.userId },
        data: {
          passwordHash: newHash,
          failedLoginAttempts: 0,
          lockedUntil: null,
        },
      });
      await this.prisma.revokeAllUserSessions(record.userId, tx);
      await this.auditService.record(
        {
          organizationId: null,
          actorUserId: record.userId,
          action: 'AUTH_PASSWORD_RESET_COMPLETED',
          resourceType: 'User',
          resourceId: record.userId,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );
    });

    return { reset: true };
  }

  async getMe(auth: AuthContext): Promise<AuthMeResponse> {
    const [user, memberships] = await Promise.all([
      this.authDb.user.findUniqueOrThrow({
        where: { id: auth.userId },
      }),
      this.prisma.listUserActiveMemberships(auth.userId),
    ]);

    const activeOrg = memberships.find((m) => m.organizationId === auth.organizationId);
    if (!activeOrg) {
      throw new ForbiddenException('Active organization membership not found.');
    }

    return {
      user: this.toUserSummary(user),
      activeOrganization: this.toOrganizationSummary(activeOrg.organization),
      role: auth.role,
      permissions: auth.permissions,
      memberships: memberships.map((m) => {
        const mRole = m.roleCode as unknown as Role;
        return {
          organizationId: m.organizationId,
          organizationName: m.organization.name,
          organizationSlug: m.organization.slug,
          role: mRole,
          permissions: getPermissionsForRole(mRole),
        };
      }),
    };
  }

  async signAccessToken(claims: VerifiedJwtClaims): Promise<string> {
    const security = getSecurityConfig();
    return this.jwtService.signAsync(claims, {
      secret: security.jwtAccessSecret,
      expiresIn: security.jwtAccessTtlSeconds,
    });
  }

  private toUserSummary(user: {
    id: string;
    email: string;
    fullName: string;
    phone: string | null;
    mfaEnabled: boolean;
    emailVerifiedAt: Date | null;
    isPlatformSuperAdmin: boolean;
  }): UserSummary {
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      phone: user.phone,
      mfaEnabled: user.mfaEnabled,
      emailVerified: user.emailVerifiedAt !== null,
      isPlatformSuperAdmin: user.isPlatformSuperAdmin,
    };
  }

  private toOrganizationSummary(org: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    currency: string;
    distanceUnit: 'KM' | 'MI';
    contactEmail?: string | null;
    contactPhone?: string | null;
    countryCode?: string | null;
    fleetSizeTarget?: number | null;
    onboardingCompletedAt?: Date | null;
    onboardingDismissedAt?: Date | null;
  }): OrganizationSummary {
    return {
      id: org.id,
      name: org.name,
      slug: org.slug,
      timezone: org.timezone,
      currency: org.currency,
      distanceUnit: org.distanceUnit,
      ...(org.contactEmail !== undefined ? { contactEmail: org.contactEmail } : {}),
      ...(org.contactPhone !== undefined ? { contactPhone: org.contactPhone } : {}),
      ...(org.countryCode !== undefined ? { countryCode: org.countryCode } : {}),
      ...(org.fleetSizeTarget !== undefined ? { fleetSizeTarget: org.fleetSizeTarget } : {}),
      ...(org.onboardingCompletedAt !== undefined
        ? { onboardingCompletedAt: org.onboardingCompletedAt?.toISOString() ?? null }
        : {}),
      ...(org.onboardingDismissedAt !== undefined
        ? { onboardingDismissedAt: org.onboardingDismissedAt?.toISOString() ?? null }
        : {}),
    };
  }
}
