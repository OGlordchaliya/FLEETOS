import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Prisma, PrismaClient } from '@prisma/client';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SystemAuthPurpose =
  | 'AUTH_LOGIN'
  | 'AUTH_REGISTER'
  | 'AUTH_SESSION_VERIFY'
  | 'AUTH_REFRESH'
  | 'AUTH_EMAIL_VERIFY'
  | 'AUTH_PASSWORD_RESET'
  | 'ORG_SWITCH'
  | 'INVITE_ACCEPT'
  | 'WEBHOOK_RESOLVE'
  | 'AUDIT_SYSTEM';

const ALLOWED_SYSTEM_PURPOSES = new Set<SystemAuthPurpose>([
  'AUTH_LOGIN',
  'AUTH_REGISTER',
  'AUTH_SESSION_VERIFY',
  'AUTH_REFRESH',
  'AUTH_EMAIL_VERIFY',
  'AUTH_PASSWORD_RESET',
  'ORG_SWITCH',
  'INVITE_ACCEPT',
  'WEBHOOK_RESOLVE',
  'AUDIT_SYSTEM',
]);

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private connected = false;

  async onModuleInit(): Promise<void> {
    if (process.env.SKIP_DB_CONNECT === 'true' || !process.env.DATABASE_URL) {
      this.logger.warn('Skipping eager PostgreSQL connection (DATABASE_URL unset or SKIP_DB_CONNECT=true).');
      return;
    }
    try {
      await this.$connect();
      this.connected = true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown connection error';
      this.logger.warn(`PostgreSQL not reachable during startup: ${message}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.connected) {
      await this.$disconnect();
      this.connected = false;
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
   * Sets transaction-local `app.current_organization_id` for PostgreSQL RLS defense in depth.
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
   * Narrow, transaction-local system context strictly for pre-tenant identity/session/webhook lookups.
   * Core fleet & telemetry tables NEVER allow system bypass and remain 100% tenant-locked.
   */
  async runInSystemAuthTransaction<T>(
    purpose: SystemAuthPurpose,
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    if (!ALLOWED_SYSTEM_PURPOSES.has(purpose)) {
      throw new Error(`Disallowed system auth context purpose: ${String(purpose)}`);
    }

    return this.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.system_auth_context', 'fleetos_auth_lookup', true)`;
      return fn(tx);
    });
  }
}
