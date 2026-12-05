import { randomBytes } from 'node:crypto';

export interface SecurityConfig {
  jwtAccessSecret: string;
  jwtRefreshSecret: string;
  jwtAccessTtlSeconds: number;
  jwtRefreshTtlDays: number;
  integrationEncryptionKey: Buffer;
  cookieSecure: boolean;
  isProduction: boolean;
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

function resolveSecret(envName: string, isProduction: boolean): string {
  const value = process.env[envName]?.trim();
  const isPlaceholder = !value || value.includes('CHANGE_ME') || value.length < 32;

  if (isProduction && isPlaceholder) {
    throw new Error(
      `Security configuration error: ${envName} must be set to a strong >=32-char secret in production.`,
    );
  }

  return isPlaceholder ? `${DEV_EPHEMERAL_FALLBACK}-${envName}` : value;
}

function resolveAes256Key(envName: string, isProduction: boolean): Buffer {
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

  if (isProduction) {
    throw new Error(
      `Security configuration error: ${envName} must be a 32-byte base64 or 64-char hex key in production.`,
    );
  }

  // Deterministic only per process in non-production when unset; never used in production.
  return Buffer.from(DEV_EPHEMERAL_FALLBACK.slice(0, 64), 'hex');
}

export function getSecurityConfig(): SecurityConfig {
  const isProduction = process.env.NODE_ENV === 'production';
  const accessSeconds = parseTtlToSeconds(process.env.JWT_ACCESS_TTL, 15 * 60);
  const refreshSeconds = parseTtlToSeconds(process.env.JWT_REFRESH_TTL, 7 * 86400);

  return {
    jwtAccessSecret: resolveSecret('JWT_ACCESS_SECRET', isProduction),
    jwtRefreshSecret: resolveSecret('JWT_REFRESH_SECRET', isProduction),
    jwtAccessTtlSeconds: accessSeconds,
    jwtRefreshTtlDays: Math.max(1, Math.round(refreshSeconds / 86400)),
    integrationEncryptionKey: resolveAes256Key('INTEGRATION_ENCRYPTION_KEY', isProduction),
    cookieSecure: process.env.COOKIE_SECURE === 'true' || isProduction,
    isProduction,
  };
}
