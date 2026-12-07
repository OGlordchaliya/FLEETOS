import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { AuthContext } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { SpatialQueryService } from '../../src/gps/spatial-query.service';
import type { PrismaService } from '../../src/prisma/prisma.service';

describe('SpatialQueryService Bounds, Input Validation & Access Control', () => {
  const orgId = '11111111-1111-4111-8111-111111111111';
  const auth = {
    organizationId: orgId,
    userId: '22222222-2222-4222-8222-222222222222',
    permissions: [],
  } as unknown as AuthContext;

  it('rejects inverted viewport bounds before hitting PostgreSQL', async () => {
    const runInTenantTransaction = vi.fn();
    const service = new SpatialQueryService({ runInTenantTransaction } as unknown as PrismaService);

    await expect(
      service.findVehiclesInViewport(auth, {
        west: 73.1,
        south: 18.8,
        east: 72.7,
        north: 19.3,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.findVehiclesInViewport(auth, {
        west: 72.7,
        south: 19.3,
        east: 73.1,
        north: 18.8,
      }),
    ).rejects.toThrow(BadRequestException);

    expect(runInTenantTransaction).not.toHaveBeenCalled();
  });

  it('rejects inverted playback dates and non-tenant/archived vehicles cleanly', async () => {
    const prisma = {
      runInTenantTransaction: vi.fn(async (_o: string, fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          vehicle: { findFirst: vi.fn().mockResolvedValue(null) },
          geofence: { findFirst: vi.fn().mockResolvedValue(null) },
        }),
      ),
    } as unknown as PrismaService;

    const service = new SpatialQueryService(prisma);

    await expect(
      service.getVehiclePlayback(auth, '33333333-3333-4333-8333-333333333333', {
        from: '2026-12-07T12:00:00Z',
        to: '2026-12-07T10:00:00Z',
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.getVehiclePlayback(auth, '33333333-3333-4333-8333-333333333333', {}),
    ).rejects.toThrow(NotFoundException);

    await expect(
      service.findVehiclesByGeofence(auth, '44444444-4444-4444-8444-444444444444'),
    ).rejects.toThrow(NotFoundException);
  });
});
