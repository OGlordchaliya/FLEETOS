import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { PermissionCode } from '@fleetos/shared-types';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import {
  REQUIRED_ANY_PERMISSIONS_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from '../decorators/permissions.decorator';
import type { AuthenticatedExpressRequest } from '../types/authenticated-request.type';

@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const requiredPermissions = this.reflector.getAllAndOverride<
      PermissionCode[] | undefined
    >(REQUIRED_PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);
    const requiredAnyPermissions = this.reflector.getAllAndOverride<
      PermissionCode[] | undefined
    >(REQUIRED_ANY_PERMISSIONS_KEY, [context.getHandler(), context.getClass()]);

    const needsAll = Boolean(requiredPermissions && requiredPermissions.length > 0);
    const needsAny = Boolean(requiredAnyPermissions && requiredAnyPermissions.length > 0);
    if (!needsAll && !needsAny) {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedExpressRequest>();
    const granted = request.auth?.permissions ?? [];

    if (needsAll && !requiredPermissions!.every((perm) => granted.includes(perm))) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Insufficient permissions for this operation.',
      });
    }

    if (needsAny && !requiredAnyPermissions!.some((perm) => granted.includes(perm))) {
      throw new ForbiddenException({
        code: 'FORBIDDEN',
        message: 'Insufficient permissions for this operation.',
      });
    }

    return true;
  }
}
