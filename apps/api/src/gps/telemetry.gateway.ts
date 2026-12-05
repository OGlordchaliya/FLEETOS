import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  OnGatewayConnection,
  OnGatewayDisconnect,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import { MembershipStatus, UserStatus } from '@prisma/client';
import type { NormalizedTelemetry } from '@fleetos/shared-types';
import type { Server, Socket } from 'socket.io';
import { getSecurityConfig } from '../common/config/security.config';
import { PrismaService } from '../prisma/prisma.service';
import type { VerifiedJwtClaims } from '../security/types/authenticated-request.type';

@WebSocketGateway({
  namespace: '/telemetry',
  cors: {
    origin: (process.env.CORS_ORIGIN ?? 'http://localhost:3000')
      .split(',')
      .map((o) => o.trim()),
    credentials: true,
  },
})
export class TelemetryGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  private server?: Server;

  private readonly logger = new Logger(TelemetryGateway.name);

  constructor(
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    try {
      const token = this.extractToken(client);
      if (!token) {
        client.disconnect(true);
        return;
      }

      const claims = await this.jwtService.verifyAsync<VerifiedJwtClaims>(token, {
        secret: getSecurityConfig().jwtAccessSecret,
      });

      if (claims.tokenType !== 'access' || !claims.sub || !claims.sid || !claims.orgId) {
        client.disconnect(true);
        return;
      }

      const session = await this.prisma.runInSystemAuthTransaction(
        'AUTH_SESSION_VERIFY',
        (tx) =>
          tx.userSession.findUnique({
            where: { id: claims.sid },
            select: {
              userId: true,
              activeOrganizationId: true,
              revokedAt: true,
              expiresAt: true,
              user: { select: { status: true } },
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
        client.disconnect(true);
        return;
      }

      const membership = await this.prisma.runInTenantTransaction(
        session.activeOrganizationId,
        (tx) =>
          tx.organizationMembership.findUnique({
            where: {
              organizationId_userId: {
                organizationId: session.activeOrganizationId,
                userId: session.userId,
              },
            },
            select: { status: true },
          }),
      );

      if (!membership || membership.status !== MembershipStatus.ACTIVE) {
        client.disconnect(true);
        return;
      }

      await client.join(`org:${session.activeOrganizationId}`);
    } catch {
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket): void {
    this.logger.debug(`Telemetry client disconnected: ${client.id}`);
  }

  broadcastTelemetry(organizationId: string, telemetry: NormalizedTelemetry): void {
    if (!this.server) return;
    this.server.to(`org:${organizationId}`).emit('telemetry:update', telemetry);
  }

  private extractToken(client: Socket): string | null {
    const authToken = client.handshake.auth?.['token'];
    if (typeof authToken === 'string' && authToken.trim().length > 0) {
      return authToken.replace(/^Bearer\s+/i, '').trim();
    }
    const header = client.handshake.headers.authorization;
    if (typeof header === 'string' && header.startsWith('Bearer ')) {
      return header.slice(7).trim();
    }
    return null;
  }
}
