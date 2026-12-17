import { randomBytes } from 'node:crypto';
import { resolveQueueRuntimeConfig, type QueueRuntimeConfig } from '../../queues/queue.config';

export interface SecurityConfig {
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  jwtAccessTtlSeconds: number;
  jwtRefreshTtlDays: number;
  integrationEncryptionKey: Buffer;
  cookieSecure: boolean;
  isProduction: boolean;
  requiresStrictSecrets: boolean;
  queue: QueueRuntimeConfig;
}

const DEV_EPHEMERAL_FALLBACK = randomBytes(48).toString('hex');

function parseTtlToSeconds(raw: string | undefined, defaultSeconds: number): number {
  if (!raw) return defaultSeconds;
  const match = /^(\d+)([smhd])$/i.exec(raw.trim());
  if (!match) return defaultSeconds;
  const value = Number(match[1]);
  const unit = (match[2] ?? 's').toLowerCase();
  if (unit === 's') return value;
  if (unit === 'm') return value * 60;
  if (unit === 'h') return value * 3600;
  if (unit === 'd') return value * 86400;
  return defaultSeconds;
}

function resolveSecret(envName: string, requiresStrictSecrets: boolean): string {
  const value = process.env[envName]?.trim();
  const isPlaceholder =
    !value ||
    value.includes('CHANGE_ME') ||
    value.includes('dev_only') ||
    value.length < 32;

  if (requiresStrictSecrets && isPlaceholder) {
    throw new Error(
      `Security configuration error: ${envName} must be set to a strong >=32-char secret in deployed environments.`,
    );
  }

  return isPlaceholder ? `${DEV_EPHEMERAL_FALLBACK}-${envName}` : value;
}

function resolveAes256Key(envName: string, requiresStrictSecrets: boolean): Buffer {
  const raw = process.env[envName]?.trim();
  if (raw && !raw.includes('CHANGE_ME')) {
    if (/^[0-9a-f]{64}$/i.test(raw)) {
      return Buffer.from(raw, 'hex');
    }
    const decoded = Buffer.from(raw, 'base64');
    if (decoded.length === 32) {
      return decoded;
    }
  }

  if (requiresStrictSecrets) {
    throw new Error(
      `Security configuration error: ${envName} must be a 32-byte base64 or 64-char hex key in deployed environments.`,
    );
  }

  return Buffer.from(DEV_EPHEMERAL_FALLBACK.slice(0, 64), 'hex');
}

function assertDatabaseRuntimeConfig(requiresStrictSecrets: boolean): void {
  if (!requiresStrictSecrets) return;
  const dbUrl = process.env.DATABASE_URL?.trim();
  const authDbUrl = process.env.AUTH_DATABASE_URL?.trim();
  if (!dbUrl || dbUrl.includes('CHANGE_ME') || dbUrl.includes('dev_only')) {
    throw new Error(
      'Security configuration error: DATABASE_URL must be configured with non-placeholder credentials in staging/production.',
    );
  }
  if (!authDbUrl || authDbUrl.includes('CHANGE_ME') || authDbUrl.includes('dev_only')) {
    throw new Error(
      'Security configuration error: AUTH_DATABASE_URL must be configured for restricted fleetos_auth role in staging/production.',
    );
  }
  if (authDbUrl === dbUrl) {
    throw new Error(
      'Security configuration error: AUTH_DATABASE_URL and DATABASE_URL must use distinct database credentials in staging/production.',
    );
  }
}

export function getSecurityConfig(): SecurityConfig {
  const nodeEnv = (process.env.NODE_ENV ?? 'development').toLowerCase();
  const isProduction = nodeEnv === 'production';
  const requiresStrictSecrets = isProduction || nodeEnv === 'staging';

  assertDatabaseRuntimeConfig(requiresStrictSecrets);
  const queue = resolveQueueRuntimeConfig();

  const jwtAccessSecret = resolveSecret('JWT_ACCESS_SECRET', requiresStrictSecrets);
  const jwtRefreshSecret = resolveSecret('JWT_REFRESH_SECRET', requiresStrictSecrets);
  if (jwtAccessSecret === jwtRefreshSecret) {
    throw new Error(
      'Security configuration error: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct secrets.',
    );
  }

  if (requiresStrictSecrets) {
    const rawCors = process.env.CORS_ORIGIN?.trim();
    const origins = rawCors ? rawCors.split(',').map((o) => o.trim()).filter(Boolean) : [];
    if (origins.length === 0 || origins.includes('*') || origins.some((o) => o.includes('CHANGE_ME'))) {
      throw new Error(
        'Security configuration error: CORS_ORIGIN must be explicitly set without "*" in staging/production.',
      );
    }
  }

  const accessSeconds = parseTtlToSeconds(process.env.JWT_ACCESS_TTL, 15 * 60);
  const refreshSeconds = parseTtlToSeconds(process.env.JWT_REFRESH_TTL, 7 * 86400);

  return {
    jwtAccessSecret,
    jwtRefreshSecret,
    jwtAccessTtlSeconds: accessSeconds,
    jwtRefreshTtlDays: Math.max(1, Math.round(refreshSeconds / 86400)),
    integrationEncryptionKey: resolveAes256Key(
      'INTEGRATION_ENCRYPTION_KEY',
      requiresStrictSecrets,
    ),
    cookieSecure: process.env.COOKIE_SECURE === 'true' || isProduction || nodeEnv === 'staging',
    isProduction,
    requiresStrictSecrets,
    queue,
  };
}
