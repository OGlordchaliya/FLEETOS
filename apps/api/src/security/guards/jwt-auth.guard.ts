import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { UserStatus } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { getSecurityConfig } from '../../common/config/security.config';
import { IS_PUBLIC_KEY } from '../decorators/public.decorator';
import type {
  AuthenticatedExpressRequest,
  VerifiedJwtClaims,
} from '../types/authenticated-request.type';

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedExpressRequest>();
    const token = this.extractBearerToken(request);
    if (!token) {
      throw new UnauthorizedException('Missing Bearer access token');
    }

    let claims: VerifiedJwtClaims;
    try {
      claims = await this.jwtService.verifyAsync<VerifiedJwtClaims>(token, {
        secret: getSecurityConfig().jwtAccessSecret,
      });
    } catch {
      throw new UnauthorizedException('Invalid or expired access token');
    }

    if (claims.tokenType !== 'access' || !claims.sub || !claims.sid || !claims.orgId) {
      throw new UnauthorizedException('Malformed access token claims');
    }

    const session = await this.prisma.runInSystemAuthTransaction(
      'AUTH_SESSION_VERIFY',
      (tx) =>
        tx.userSession.findUnique({
          where: { id: claims.sid },
          select: {
            id: true,
            userId: true,
            activeOrganizationId: true,
            expiresAt: true,
            revokedAt: true,
            user: {
              select: {
                id: true,
                email: true,
                status: true,
                isPlatformSuperAdmin: true,
              },
            },
          },
        }),
    );

    if (
      !session ||
      session.revokedAt !== null ||
      session.expiresAt <= new Date() ||
      session.userId !== claims.sub ||
      session.user.status !== UserStatus.ACTIVE
    ) {
      throw new UnauthorizedException('Session has expired or been revoked');
    }

    request.jwtClaims = {
      sub: session.user.id,
      sid: session.id,
      orgId: session.activeOrganizationId,
      email: session.user.email,
      isSuperAdmin: session.user.isPlatformSuperAdmin,
      tokenType: 'access',
    };

    return true;
  }

  private extractBearerToken(request: AuthenticatedExpressRequest): string | null {
    const authHeader = request.headers.authorization;
    if (!authHeader) return null;
    const [scheme, value] = authHeader.split(' ');
    if (scheme?.toLowerCase() !== 'bearer' || !value) return null;
    return value.trim();
  }
}
