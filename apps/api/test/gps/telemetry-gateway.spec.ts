import { JwtService } from '@nestjs/jwt';
import { WsException } from '@nestjs/websockets';
import { MembershipStatus, OrganizationStatus, UserStatus } from '@prisma/client';
import { DeviceConnectionStatus, PermissionCode, TelemetryDataSource } from '@fleetos/shared-types';
import type { Socket, Server } from 'socket.io';
import { describe, expect, it, vi } from 'vitest';
import { TelemetryGateway } from '../../src/gps/telemetry.gateway';
import type { PrismaService } from '../../src/prisma/prisma.service';

describe('TelemetryGateway WebSocket Auth, RBAC & Tenant Room Isolation', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const otherOrgId = '22222222-2222-4222-8222-222222222222';
  const userId = '33333333-3333-4333-8333-333333333333';
  const sid = '44444444-4444-4444-8444-444444444444';

  function createMockSocket(token?: string): Socket {
    return {
      id: 'sock-1',
      data: {},
      handshake: {
        auth: token ? { token } : {},
        headers: {},
      },
      disconnect: vi.fn(),
      join: vi.fn().mockResolvedValue(undefined),
    } as unknown as Socket;
  }

  function createGateway(options?: {
    claims?: Record<string, unknown>;
    session?: Record<string, unknown> | null;
    membership?: Record<string, unknown> | null;
  }) {
    const jwtService = {
      verifyAsync: vi.fn().mockResolvedValue(
        options?.claims ?? {
          tokenType: 'access',
          sub: userId,
          sid,
          orgId,
        },
      ),
    } as unknown as JwtService;

    const prisma = {
      verifyAccessSessionById: vi.fn().mockResolvedValue(
        options && 'session' in options
          ? options.session
          : {
              id: sid,
              userId,
              activeOrganizationId: orgId,
              expiresAt: new Date(Date.now() + 60_000),
              revokedAt: null,
              user: { id: userId, status: UserStatus.ACTIVE, email: 'ops@fleetos.local', isPlatformSuperAdmin: false },
            },
      ),
      runInTenantTransaction: vi.fn(async (_o: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          organizationMembership: {
            findUnique: vi.fn().mockResolvedValue(
              options && 'membership' in options
                ? options.membership
                : {
                    status: MembershipStatus.ACTIVE,
                    organization: { status: OrganizationStatus.ACTIVE },
                    role: {
                      permissions: [{ permission: { code: PermissionCode.TELEMETRY_READ } }],
                    },
                  },
            ),
          },
        }),
      ),
    } as unknown as PrismaService;

    return new TelemetryGateway(jwtService, prisma);
  }

  it('disconnects unauthenticated sockets, mismatched org claims, suspended orgs, and roles lacking TELEMETRY_READ', async () => {
    const gw = createGateway();
    const noTokenSock = createMockSocket(undefined);
    await gw.handleConnection(noTokenSock);
    expect(noTokenSock.disconnect).toHaveBeenCalledWith(true);

    // JWT claims org does not match activeOrganizationId in session
    const gwMismatch = createGateway({
      claims: { tokenType: 'access', sub: userId, sid, orgId: otherOrgId },
    });
    const mismatchSock = createMockSocket('valid-jwt');
    await gwMismatch.handleConnection(mismatchSock);
    expect(mismatchSock.disconnect).toHaveBeenCalledWith(true);
    expect(mismatchSock.join).not.toHaveBeenCalled();

    // Suspended organization rejected
    const gwSuspended = createGateway({
      membership: {
        status: MembershipStatus.ACTIVE,
        organization: { status: OrganizationStatus.SUSPENDED },
        role: { permissions: [{ permission: { code: PermissionCode.TELEMETRY_READ } }] },
      },
    });
    const suspendedSock = createMockSocket('valid-jwt');
    await gwSuspended.handleConnection(suspendedSock);
    expect(suspendedSock.disconnect).toHaveBeenCalledWith(true);

    // Role lacking TELEMETRY_READ rejected
    const gwNoPerm = createGateway({
      membership: {
        status: MembershipStatus.ACTIVE,
        organization: { status: OrganizationStatus.ACTIVE },
        role: { permissions: [{ permission: { code: PermissionCode.VEHICLES_READ } }] },
      },
    });
    const noPermSock = createMockSocket('valid-jwt');
    await gwNoPerm.handleConnection(noPermSock);
    expect(noPermSock.disconnect).toHaveBeenCalledWith(true);
  });

  it('joins authorized org room cleanly, blocks cross-tenant subscribe attempts, and broadcasts strictly to target org room', async () => {
    const gw = createGateway();
    const sock = createMockSocket('valid-jwt');
    await gw.handleConnection(sock);

    expect(sock.disconnect).not.toHaveBeenCalled();
    expect(sock.join).toHaveBeenCalledWith(`org:${orgId}`);

    await expect(
      gw.handleSubscribeRequest(sock, { organizationId: otherOrgId }),
    ).rejects.toThrow(WsException);
    expect(sock.disconnect).toHaveBeenCalledWith(true);

    const emit = vi.fn();
    const to = vi.fn().mockReturnValue({ emit });
    (gw as unknown as { server: Server }).server = { to } as unknown as Server;

    gw.broadcastTelemetry(orgId, {
      vehicleId: 'veh-1',
      deviceId: 'dev-1',
      deviceIdentifier: 'HW-1',
      latitude: 19.076,
      longitude: 72.8777,
      speedKmh: 50,
      heading: 0,
      ignitionOn: true,
      odometerKm: null,
      accuracyMeters: null,
      recordedAt: '2026-12-07T10:00:00Z',
      dataSource: TelemetryDataSource.WEBHOOK,
      isSimulated: false,
      connectionStatus: DeviceConnectionStatus.ONLINE,
    });

    expect(to).toHaveBeenCalledWith(`org:${orgId}`);
    expect(emit).toHaveBeenCalledWith(
      'telemetry:update',
      expect.objectContaining({ vehicleId: 'veh-1', organizationId: orgId }),
    );

    // Blank organizationId must never emit un-scoped broadcasts
    emit.mockClear();
    gw.broadcastTelemetry('   ', {
      vehicleId: 'veh-1',
      deviceId: 'dev-1',
      deviceIdentifier: 'HW-1',
      latitude: 19.076,
      longitude: 72.8777,
      speedKmh: 50,
      heading: 0,
      ignitionOn: true,
      odometerKm: null,
      accuracyMeters: null,
      recordedAt: '2026-12-07T10:00:00Z',
      dataSource: TelemetryDataSource.WEBHOOK,
      isSimulated: false,
      connectionStatus: DeviceConnectionStatus.ONLINE,
    });
    expect(emit).not.toHaveBeenCalled();
  });

  it('rejects empty-string or non-string organizationId in telemetry:subscribe fail-closed', async () => {
    const gw = createGateway();
    const disconnectEmpty = vi.fn();
    const joinEmpty = vi.fn();

    await expect(
      gw.handleSubscribeRequest(
        {
          id: 'sock-empty-org',
          data: { organizationId: orgId },
          disconnect: disconnectEmpty,
          join: joinEmpty,
        } as never,
        { organizationId: '' },
      ),
    ).rejects.toThrow('Cross-tenant WebSocket subscription forbidden.');
    expect(disconnectEmpty).toHaveBeenCalledWith(true);
    expect(joinEmpty).not.toHaveBeenCalled();

    const disconnectNonStr = vi.fn();
    await expect(
      gw.handleSubscribeRequest(
        {
          id: 'sock-nonstr-org',
          data: { organizationId: orgId },
          disconnect: disconnectNonStr,
          join: joinEmpty,
        } as never,
        { organizationId: { bad: true } } as never,
      ),
    ).rejects.toThrow('Cross-tenant WebSocket subscription forbidden.');
    expect(disconnectNonStr).toHaveBeenCalledWith(true);
  });
});
