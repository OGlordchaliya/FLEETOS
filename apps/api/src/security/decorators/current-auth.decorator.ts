import { createParamDecorator, ExecutionContext, UnauthorizedException } from '@nestjs/common';
import type { AuthContext } from '@fleetos/shared-types';
import type { AuthenticatedExpressRequest } from '../types/authenticated-request.type';

export const CurrentAuth = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthContext => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedExpressRequest>();
    if (!request.auth) {
      throw new UnauthorizedException('Authentication context unavailable');
    }
    return request.auth;
  },
);
