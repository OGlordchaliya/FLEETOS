import { Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  ConnectedSocket,
  MessageBody,
  OnGatewayConnection,
  OnGatewayDisconnect,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  WsException,
} from '@nestjs/websockets';
import { MembershipStatus, OrganizationStatus, UserStatus } from '@prisma/client';
import { PermissionCode, type NormalizedTelemetry } from '@fleetos/shared-types';
import type { Server, Socket } from 'socket.io';
import { getSecurityConfig } from '../common/config/security.config';
import { PrismaService } from '../prisma/prisma.service';
import type { VerifiedJwtClaims } from '../security/types/authenticated-request.type';

@WebSocketGateway({
  namespace: '/telemetry',
  cors: {
    origin: (process.env.CORS_ORIGIN ?? 'http://localhost:3000')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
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
        algorithms: ['HS256'],
      });

      if (claims.tokenType !== 'access' || !claims.sub || !claims.sid || !claims.orgId) {
        client.disconnect(true);
        return;
      }

      const session = await this.prisma.verifyAccessSessionById(claims.sid, claims.sub);

      if (
        !session ||
        session.revokedAt !== null ||
        session.expiresAt <= new Date() ||
        session.userId !== claims.sub ||
        session.activeOrganizationId !== claims.orgId ||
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
            select: {
              status: true,
              organization: { select: { status: true } },
              role: {
                select: {
                  permissions: {
                    select: { permission: { select: { code: true } } },
                  },
                },
              },
            },
          }),
      );

      if (
        !membership ||
        membership.status !== MembershipStatus.ACTIVE ||
        membership.organization.status === OrganizationStatus.SUSPENDED
      ) {
        client.disconnect(true);
        return;
      }

      const hasTelemetryRead = membership.role.permissions.some(
        (rp) => rp.permission.code === PermissionCode.TELEMETRY_READ,
      );
      if (!hasTelemetryRead) {
        client.disconnect(true);
        return;
      }

      client.data = {
        ...(typeof client.data === 'object' && client.data ? client.data : {}),
        userId: session.userId,
        organizationId: session.activeOrganizationId,
      };

      await client.join(`org:${session.activeOrganizationId}`);
    } catch {
      client.disconnect(true);
    }
  }

  handleDisconnect(client: Socket): void {
    this.logger.debug(`Telemetry client disconnected: ${client.id}`);
  }

  @SubscribeMessage('telemetry:subscribe')
  async handleSubscribeRequest(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: { organizationId?: string } | undefined,
  ): Promise<{ subscribedOrganizationId: string }> {
    const boundOrgId = (client.data as { organizationId?: string } | undefined)?.organizationId;
    if (!boundOrgId) {
      client.disconnect(true);
      throw new WsException('Unauthorized telemetry socket.');
    }

    if (
      payload?.organizationId !== undefined &&
      (typeof payload.organizationId !== 'string' || payload.organizationId !== boundOrgId)
    ) {
      client.disconnect(true);
      throw new WsException('Cross-tenant WebSocket subscription forbidden.');
    }

    await client.join(`org:${boundOrgId}`);
    return { subscribedOrganizationId: boundOrgId };
  }

  broadcastTelemetry(organizationId: string, telemetry: NormalizedTelemetry): void {
    if (!this.server || typeof organizationId !== 'string' || organizationId.trim().length === 0) {
      return;
    }
    this.server.to(`org:${organizationId}`).emit('telemetry:update', {
      ...telemetry,
      organizationId,
    });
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
