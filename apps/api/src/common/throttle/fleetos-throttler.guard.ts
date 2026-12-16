import { ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { ThrottlerGuard, type ThrottlerRequest } from '@nestjs/throttler';

export const SENSITIVE_AUTH_THROTTLE_KEY = 'fleetos_sensitive_auth_throttle';

/**
 * Marks security-sensitive authentication endpoints (login, register, refresh, password reset, email verify)
 * so Redis outage policy (`auth`) applies fail-closed protection in production when Redis is configured.
 */
export const SensitiveAuthThrottle = () => SetMetadata(SENSITIVE_AUTH_THROTTLE_KEY, true);

/**
 * Hardened distributed ThrottlerGuard:
 * - Never reads arbitrary client-supplied X-Forwarded-For / X-Tenant-Id / X-User-Id headers.
 * - Uses Express `req.ip` (which trusts proxy hops ONLY when TRUST_PROXY is explicitly configured).
 * - Routes sensitive auth handlers to the `auth` policy name for metrics and fail-closed outage handling.
 * - Emits sanitized 429 messages with zero Redis internal details.
 */
@Injectable()
export class FleetOsThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const ip = typeof req['ip'] === 'string' && req['ip'].length > 0 ? req['ip'] : null;
    const socket = req['socket'] as { remoteAddress?: string } | undefined;
    const remote =
      typeof socket?.remoteAddress === 'string' && socket.remoteAddress.length > 0
        ? socket.remoteAddress
        : null;
    return ip ?? remote ?? 'unknown';
  }

  protected override async handleRequest(requestProps: ThrottlerRequest): Promise<boolean> {
    const isSensitive = this.reflector.getAllAndOverride<boolean>(SENSITIVE_AUTH_THROTTLE_KEY, [
      requestProps.context.getHandler(),
      requestProps.context.getClass(),
    ]);
    if (isSensitive) {
      return super.handleRequest({
        ...requestProps,
        throttler: {
          ...requestProps.throttler,
          name: 'auth',
        },
      });
    }
    return super.handleRequest(requestProps);
  }

  protected override async getErrorMessage(): Promise<string> {
    return 'Too many requests. Please slow down and try again later.';
  }

  protected override async shouldSkip(context: ExecutionContext): Promise<boolean> {
    return super.shouldSkip(context);
  }
}
