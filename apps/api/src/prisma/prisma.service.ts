import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import {
  DistanceUnit,
  GpsIntegrationMode,
  OrganizationStatus,
  Prisma,
  PrismaClient,
  RoleCode,
  UserStatus,
} from '@prisma/client';
import { sanitizeConnectionErrorMessage } from '../queues/queue.config';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface VerifiedSessionRecord {
  id: string;
  userId: string;
  activeOrganizationId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  user: {
    id: string;
    email: string;
    status: UserStatus;
    isPlatformSuperAdmin: boolean;
  };
}

export interface RefreshSessionRecord {
  id: string;
  userId: string;
  activeOrganizationId: string;
  expiresAt: Date;
  revokedAt: Date | null;
  user: {
    id: string;
    email: string;
    fullName: string;
    phone: string | null;
    mfaEnabled: boolean;
    emailVerifiedAt: Date | null;
    isPlatformSuperAdmin: boolean;
    status: UserStatus;
  };
  activeOrganization: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    currency: string;
    distanceUnit: DistanceUnit;
  };
}

export interface ActiveUserMembershipRecord {
  organizationId: string;
  organization: {
    id: string;
    name: string;
    slug: string;
    timezone: string;
    currency: string;
    distanceUnit: DistanceUnit;
    status: OrganizationStatus;
  };
  roleCode: RoleCode;
  permissionCodes: string[];
}

export interface InvitationLookupRecord {
  id: string;
  organizationId: string;
  email: string;
  roleId: string;
  roleCode: RoleCode;
  invitedById: string | null;
  expiresAt: Date;
  acceptedAt: Date | null;
}

export interface ActiveWebhookIntegrationRecord {
  id: string;
  organizationId: string;
  status: string;
  credentialsEncrypted: string;
  provider: {
    code: string;
    integrationMode: GpsIntegrationMode;
  };
}

export interface SystemAuditLogRecordInput {
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  metadataJson?: Prisma.InputJsonValue;
  ipAddress: string | null;
  userAgent: string | null;
}

export const PRISMA_CLIENT_OPTIONS = Symbol('PRISMA_CLIENT_OPTIONS');
export const PRISMA_EXPLICIT_AUTH_URL = Symbol('PRISMA_EXPLICIT_AUTH_URL');

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private readonly authClient: PrismaClient;
  private readonly hasSeparateAuthClient: boolean;
  private connected = false;
  private authConnected = false;

  constructor(
    @Optional() @Inject(PRISMA_CLIENT_OPTIONS) optionsArg?: Prisma.PrismaClientOptions,
    @Optional() @Inject(PRISMA_EXPLICIT_AUTH_URL) explicitAuthDatabaseUrl?: string,
  ) {
    super(optionsArg);
    const authUrl =
      explicitAuthDatabaseUrl?.trim() ??
      (optionsArg?.datasources && 'db' in optionsArg.datasources
        ? undefined
        : process.env.AUTH_DATABASE_URL?.trim());

    if (authUrl && authUrl.length > 0) {
      this.authClient = new PrismaClient({ datasources: { db: { url: authUrl } } });
      this.hasSeparateAuthClient = true;
    } else {
      this.authClient = this;
      this.hasSeparateAuthClient = false;
    }
  }

  /**
   * Returns the restricted authentication/bootstrap client (`fleetos_auth` when AUTH_DATABASE_URL is configured).
   * Core fleet and telemetry tables must NEVER be queried through this client.
   */
  getAuthClient(): PrismaClient {
    return this.authClient;
  }

  async onModuleInit(): Promise<void> {
    if (process.env.SKIP_DB_CONNECT === 'true' || !process.env.DATABASE_URL) {
      this.logger.warn(
        'Skipping eager PostgreSQL connection (DATABASE_URL unset or SKIP_DB_CONNECT=true).',
      );
      return;
    }
    try {
      await this.$connect();
      this.connected = true;
      if (this.hasSeparateAuthClient) {
        await this.authClient.$connect();
        this.authConnected = true;
      }
    } catch (error) {
      this.logger.warn(
        `PostgreSQL not reachable during startup: ${sanitizeConnectionErrorMessage(error)}`,
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.connected) {
      await this.$disconnect();
      this.connected = false;
    }
    if (this.hasSeparateAuthClient && this.authConnected) {
      await this.authClient.$disconnect();
      this.authConnected = false;
    }
  }

  async isDatabaseReady(): Promise<boolean> {
    if (!process.env.DATABASE_URL) return false;
    try {
      await this.$queryRaw`SELECT 1`;
      this.connected = true;
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Executes database work inside a PostgreSQL transaction bound to a verified tenant organization ID.
   * Sets transaction-local `app.current_organization_id` for fail-closed PostgreSQL RLS.
   */
  async runInTenantTransaction<T>(
    organizationId: string,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!UUID_REGEX.test(organizationId)) {
      throw new Error('Invalid organizationId for tenant transaction');
    }

    return this.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.current_organization_id', ${organizationId}, true)`;
      return fn(tx);
    });
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: resolves one session by primary key + matching user ID.
   */
  async verifyAccessSessionById(
    sessionId: string,
    userId: string,
  ): Promise<VerifiedSessionRecord | null> {
    if (!UUID_REGEX.test(sessionId) || !UUID_REGEX.test(userId)) {
      return null;
    }

    const rows = await this.authClient.$queryRaw<
      Array<{
        id: string;
        user_id: string;
        active_organization_id: string;
        expires_at: Date;
        revoked_at: Date | null;
        user_email: string;
        user_status: UserStatus;
        is_platform_super_admin: boolean;
      }>
    >`SELECT * FROM "public"."fn_auth_get_session_by_id"(CAST(${sessionId} AS uuid), CAST(${userId} AS uuid))`;

    const row = rows[0];
    if (!row) return null;

    return {
      id: row.id,
      userId: row.user_id,
      activeOrganizationId: row.active_organization_id,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      user: {
        id: row.user_id,
        email: row.user_email,
        status: row.user_status,
        isPlatformSuperAdmin: row.is_platform_super_admin,
      },
    };
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: resolves a refresh session exclusively by SHA-256 token hash.
   */
  async findSessionByRefreshHash(
    refreshTokenHash: string,
  ): Promise<RefreshSessionRecord | null> {
    const rows = await this.authClient.$queryRaw<
      Array<{
        id: string;
        user_id: string;
        active_organization_id: string;
        expires_at: Date;
        revoked_at: Date | null;
        user_email: string;
        user_full_name: string;
        user_phone: string | null;
        user_mfa_enabled: boolean;
        user_email_verified_at: Date | null;
        user_is_platform_super_admin: boolean;
        user_status: UserStatus;
        org_name: string;
        org_slug: string;
        org_timezone: string;
        org_currency: string;
        org_distance_unit: DistanceUnit;
      }>
    >`SELECT * FROM "public"."fn_auth_find_session_by_refresh_hash"(${refreshTokenHash})`;

    const row = rows[0];
    if (!row) return null;

    return {
      id: row.id,
      userId: row.user_id,
      activeOrganizationId: row.active_organization_id,
      expiresAt: row.expires_at,
      revokedAt: row.revoked_at,
      user: {
        id: row.user_id,
        email: row.user_email,
        fullName: row.user_full_name,
        phone: row.user_phone,
        mfaEnabled: row.user_mfa_enabled,
        emailVerifiedAt: row.user_email_verified_at,
        isPlatformSuperAdmin: row.user_is_platform_super_admin,
        status: row.user_status,
      },
      activeOrganization: {
        id: row.active_organization_id,
        name: row.org_name,
        slug: row.org_slug,
        timezone: row.org_timezone,
        currency: row.org_currency,
        distanceUnit: row.org_distance_unit,
      },
    };
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: lists ONLY active organization memberships belonging to userId.
   */
  async listUserActiveMemberships(userId: string): Promise<ActiveUserMembershipRecord[]> {
    if (!UUID_REGEX.test(userId)) {
      return [];
    }

    const rows = await this.authClient.$queryRaw<
      Array<{
        organization_id: string;
        organization_name: string;
        organization_slug: string;
        organization_timezone: string;
        organization_currency: string;
        organization_distance_unit: DistanceUnit;
        organization_status: OrganizationStatus;
        role_code: RoleCode;
        permission_codes: string[];
      }>
    >`SELECT * FROM "public"."fn_auth_list_user_memberships"(CAST(${userId} AS uuid))`;

    return rows.map((row) => ({
      organizationId: row.organization_id,
      organization: {
        id: row.organization_id,
        name: row.organization_name,
        slug: row.organization_slug,
        timezone: row.organization_timezone,
        currency: row.organization_currency,
        distanceUnit: row.organization_distance_unit,
        status: row.organization_status,
      },
      roleCode: row.role_code,
      permissionCodes: row.permission_codes ?? [],
    }));
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: revokes one explicit user session.
   */
  async revokeUserSession(sessionId: string, userId: string): Promise<number> {
    if (!UUID_REGEX.test(sessionId) || !UUID_REGEX.test(userId)) {
      return 0;
    }

    const rows = await this.authClient.$queryRaw<Array<{ revoked_count: number }>>`
      SELECT "public"."fn_auth_revoke_session"(CAST(${sessionId} AS uuid), CAST(${userId} AS uuid)) AS "revoked_count"
    `;
    return rows[0]?.revoked_count ?? 0;
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: revokes all active sessions for one user.
   */
  async revokeAllUserSessions(
    userId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    if (!UUID_REGEX.test(userId)) {
      return 0;
    }

    const client = tx ?? this.authClient;
    const rows = await client.$queryRaw<Array<{ revoked_count: number }>>`
      SELECT "public"."fn_auth_revoke_all_user_sessions"(CAST(${userId} AS uuid)) AS "revoked_count"
    `;
    return rows[0]?.revoked_count ?? 0;
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: atomically validates active membership in SQL and updates active org.
   */
  async switchUserSessionOrganization(
    sessionId: string,
    userId: string,
    targetOrganizationId: string,
  ): Promise<boolean> {
    if (
      !UUID_REGEX.test(sessionId) ||
      !UUID_REGEX.test(userId) ||
      !UUID_REGEX.test(targetOrganizationId)
    ) {
      return false;
    }

    const rows = await this.authClient.$queryRaw<Array<{ switched: boolean }>>`
      SELECT "public"."fn_auth_switch_session_org"(
        CAST(${sessionId} AS uuid),
        CAST(${userId} AS uuid),
        CAST(${targetOrganizationId} AS uuid)
      ) AS "switched"
    `;
    return rows[0]?.switched === true;
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: resolves one invitation by SHA-256 token hash.
   */
  async findInvitationByTokenHash(
    tokenHash: string,
  ): Promise<InvitationLookupRecord | null> {
    const rows = await this.authClient.$queryRaw<
      Array<{
        id: string;
        organization_id: string;
        email: string;
        role_id: string;
        role_code: RoleCode;
        invited_by_id: string | null;
        expires_at: Date;
        accepted_at: Date | null;
      }>
    >`SELECT * FROM "public"."fn_auth_find_invitation_by_token_hash"(${tokenHash})`;

    const row = rows[0];
    if (!row) return null;

    return {
      id: row.id,
      organizationId: row.organization_id,
      email: row.email,
      roleId: row.role_id,
      roleCode: row.role_code,
      invitedById: row.invited_by_id,
      expiresAt: row.expires_at,
      acceptedAt: row.accepted_at,
    };
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: resolves one active non-simulator webhook integration config by UUID.
   */
  async resolveActiveWebhookIntegration(
    configId: string,
  ): Promise<ActiveWebhookIntegrationRecord | null> {
    if (!UUID_REGEX.test(configId)) {
      return null;
    }

    const rows = await this.authClient.$queryRaw<
      Array<{
        id: string;
        organization_id: string;
        status: string;
        credentials_encrypted: string;
        provider_code: string;
        provider_integration_mode: GpsIntegrationMode;
      }>
    >`SELECT * FROM "public"."fn_gps_resolve_active_webhook_config"(CAST(${configId} AS uuid))`;

    const row = rows[0];
    if (!row) return null;

    return {
      id: row.id,
      organizationId: row.organization_id,
      status: row.status,
      credentialsEncrypted: row.credentials_encrypted,
      provider: {
        code: row.provider_code,
        integrationMode: row.provider_integration_mode,
      },
    };
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: resolves one active TCP-eligible
   * GPS device by 15-digit IMEI for the binary TCP handshake. Fails closed (`null`) if unmatched
   * or ambiguous across tenants (>1 row).
   */
  async resolveTcpDeviceByImei(imei: string): Promise<{
    id: string;
    organizationId: string;
    integrationConfigId: string;
    vehicleId: string | null;
    deviceIdentifier: string;
  } | null> {
    const trimmed = imei.trim();
    if (!/^\d{15}$/.test(trimmed)) {
      return null;
    }

    const rows = await this.authClient.$queryRaw<
      Array<{
        id: string;
        organization_id: string;
        integration_config_id: string;
        vehicle_id: string | null;
        device_identifier: string;
        imei_or_serial: string | null;
        integration_status: string;
        integration_mode: GpsIntegrationMode;
        organization_status: string;
      }>
    >`SELECT * FROM "public"."fn_gps_resolve_tcp_device_by_imei"(${trimmed})`;

    // Fail closed against cross-tenant IMEI collisions or duplicate registrations.
    if (rows.length !== 1) {
      return null;
    }
    const row = rows[0]!;
    return {
      id: row.id,
      organizationId: row.organization_id,
      integrationConfigId: row.integration_config_id,
      vehicleId: row.vehicle_id,
      deviceIdentifier: row.device_identifier,
    };
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: writes null-organization system audit events without bypassing tenant read/write RLS.
   */
  async insertSystemAuditLog(
    entry: SystemAuditLogRecordInput,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (entry.actorUserId !== null && !UUID_REGEX.test(entry.actorUserId)) {
      throw new Error('Invalid actorUserId for system audit log');
    }

    const metadataString =
      entry.metadataJson !== undefined ? JSON.stringify(entry.metadataJson) : null;
    const client = tx ?? this.authClient;

    await client.$executeRaw`
      SELECT "public"."fn_audit_insert_system_log"(
        CAST(${entry.actorUserId} AS uuid),
        ${entry.action},
        ${entry.resourceType},
        ${entry.resourceId},
        CAST(${metadataString} AS jsonb),
        ${entry.ipAddress},
        ${entry.userAgent}
      )
    `;
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: paginates non-suspended organization IDs
   * for background maintenance sweepers, which then execute per-tenant DML inside `runInTenantTransaction()`.
   */
  async listActiveOrganizationIdsBatch(
    afterId: string | null,
    limit = 100,
  ): Promise<string[]> {
    if (afterId !== null && !UUID_REGEX.test(afterId)) {
      throw new Error('Invalid afterId cursor for organization pagination');
    }

    const safeLimit = Math.min(Math.max(Math.trunc(limit), 1), 200);
    const rows = await this.authClient.$queryRaw<Array<{ id: string }>>`
      SELECT "id"
      FROM "public"."fn_gps_list_active_organization_ids"(
        CAST(${afterId} AS uuid),
        CAST(${safeLimit} AS integer)
      )
    `;

    return rows.map((row) => row.id);
  }

  /**
   * Narrow SECURITY DEFINER boundary on restricted `fleetos_auth`: lists active sessions belonging ONLY to userId.
   * Never exposes refresh_token_hash.
   */
  async listUserActiveSessions(
    userId: string,
  ): Promise<
    Array<{
      id: string;
      activeOrganizationId: string;
      organizationName: string;
      ipAddress: string | null;
      userAgent: string | null;
      createdAt: Date;
      expiresAt: Date;
    }>
  > {
    if (!UUID_REGEX.test(userId)) {
      return [];
    }

    const rows = await this.authClient.$queryRaw<
      Array<{
        id: string;
        active_organization_id: string;
        organization_name: string;
        ip_address: string | null;
        user_agent: string | null;
        created_at: Date;
        expires_at: Date;
      }>
    >`SELECT * FROM "public"."fn_auth_list_user_sessions"(CAST(${userId} AS uuid))`;

    return rows.map((r) => ({
      id: r.id,
      activeOrganizationId: r.active_organization_id,
      organizationName: r.organization_name,
      ipAddress: r.ip_address,
      userAgent: r.user_agent,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
    }));
  }
}
