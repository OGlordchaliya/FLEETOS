import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedExpressRequest } from '../types/authenticated-request.type';

export const REQUIRE_SUPER_ADMIN_KEY = 'require_platform_super_admin';

export const RequireSuperAdmin = () => SetMetadata(REQUIRE_SUPER_ADMIN_KEY, true);

/**
 * Strict Platform Super Admin authorization guard (K-03).
 * Never permits ordinary ORG_OWNER or ORG_ADMIN users to invoke platform admin routes.
 */
@Injectable()
export class SuperAdminGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const required = this.reflector.getAllAndOverride<boolean>(REQUIRE_SUPER_ADMIN_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (!required) return true;

    const req = context.switchToHttp().getRequest<AuthenticatedExpressRequest>();
    if (!req.auth || req.auth.isPlatformSuperAdmin !== true) {
      throw new ForbiddenException('Platform Super Admin privilege is required.');
    }
    return true;
  }
}
