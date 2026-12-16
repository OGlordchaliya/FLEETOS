import { CanActivate, ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { InjectThrottlerStorage, ThrottlerException, type ThrottlerStorage } from '@nestjs/throttler';
import { createHash } from 'node:crypto';
import type { Response } from 'express';
import { IS_PUBLIC_KEY } from '../../security/decorators/public.decorator';
import type { AuthenticatedExpressRequest } from '../../security/types/authenticated-request.type';

function sha256Short(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 32);
}

function readPositiveIntEnv(name: string, fallback: number): number {
  const parsed = Number(process.env[name]);
  return Number.isFinite(parsed) && parsed >= 1 ? Math.trunc(parsed) : fallback;
}

/**
 * Post-authentication distributed rate-limit guard enforcing shared Redis-backed quotas per
 * cryptographically verified user and tenant organization (`req.auth` only — never client headers).
 */
@Injectable()
export class TenantRateLimitGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @InjectThrottlerStorage() private readonly storage: ThrottlerStorage,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<AuthenticatedExpressRequest>();
    const res = http.getResponse<Response>();
    if (!req.auth) return true;

    const ttlMs = readPositiveIntEnv('THROTTLE_WINDOW_MS', 60_000);
    const userLimit = readPositiveIntEnv('THROTTLE_USER_LIMIT_PER_MIN', 120);
    const tenantLimit = readPositiveIntEnv('THROTTLE_TENANT_LIMIT_PER_MIN', 600);

    const userKey = sha256Short(`${req.auth.organizationId}:${req.auth.userId}`);
    const tenantKey = sha256Short(req.auth.organizationId);

    const userRecord = await this.storage.increment(userKey, ttlMs, userLimit, 0, 'user');
    if (userRecord.isBlocked) {
      this.applyHeaders(res, 'user', userLimit, 0, userRecord.timeToExpire);
      throw new ThrottlerException('User rate limit exceeded. Please slow down and try again later.');
    }

    const tenantRecord = await this.storage.increment(tenantKey, ttlMs, tenantLimit, 0, 'tenant');
    if (tenantRecord.isBlocked) {
      this.applyHeaders(res, 'tenant', tenantLimit, 0, tenantRecord.timeToExpire);
      throw new ThrottlerException('Organization rate limit exceeded. Please slow down and try again later.');
    }

    this.applyHeaders(res, 'user', userLimit, Math.max(0, userLimit - userRecord.totalHits), userRecord.timeToExpire);
    this.applyHeaders(
      res,
      'tenant',
      tenantLimit,
      Math.max(0, tenantLimit - tenantRecord.totalHits),
      tenantRecord.timeToExpire,
    );
    return true;
  }

  private applyHeaders(
    res: Response,
    scope: 'user' | 'tenant',
    limit: number,
    remaining: number,
    retryAfterSec: number,
  ): void {
    if (typeof res.setHeader !== 'function') return;
    res.setHeader(`X-RateLimit-Limit-${scope}`, String(limit));
    res.setHeader(`X-RateLimit-Remaining-${scope}`, String(remaining));
    if (remaining === 0) {
      res.setHeader('Retry-After', String(Math.max(1, retryAfterSec)));
    }
  }
}
