import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { PlanTier, VehicleStatus as PrismaVehicleStatus } from '@prisma/client';
import { AuthContext, PermissionCode, Role } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { EntitlementService } from '../../src/entitlements/entitlement.service';
import { PrismaService } from '../../src/prisma/prisma.service';
import { VehiclesService } from '../../src/vehicles/vehicles.service';

describe('Entitlements & VehiclesService', () => {
  const auth: AuthContext = {
    userId: 'user-1',
    sessionId: 'sess-1',
    organizationId: '11111111-1111-1111-1111-111111111111',
    email: 'manager@acme.com',
    role: Role.FLEET_MANAGER,
    permissions: [PermissionCode.VEHICLES_READ, PermissionCode.VEHICLES_WRITE],
    isPlatformSuperAdmin: false,
  };

  it('enforces subscription vehicle quota on backend', async () => {
    const mockPrisma = {
      subscription: {
        findUnique: vi.fn().mockResolvedValue({ maxVehicles: 10, planTier: PlanTier.FREE_TRIAL }),
      },
      vehicle: {
        count: vi.fn().mockResolvedValue(10),
      },
    } as unknown as PrismaService;

    const entitlementService = new EntitlementService(mockPrisma);
    await expect(entitlementService.assertVehicleQuota(auth.organizationId)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('rejects odometer regression when updating a vehicle', async () => {
    const tx = {
      vehicle: {
        findFirst: vi.fn().mockResolvedValue({
          id: 'veh-1',
          organizationId: auth.organizationId,
          odometerKm: 50000,
          status: PrismaVehicleStatus.ACTIVE,
        }),
      },
    };
    const mockPrisma = {
      runInTenantTransaction: vi.fn((_orgId: string, fn: (t: typeof tx) => Promise<unknown>) =>
        fn(tx),
      ),
    } as unknown as PrismaService;

    const vehiclesService = new VehiclesService(
      mockPrisma,
      { assertVehicleQuota: vi.fn() } as unknown as EntitlementService,
      { record: vi.fn() } as unknown as AuditService,
    );

    await expect(
      vehiclesService.update(auth, 'veh-1', { odometerKm: 49000 }),
    ).rejects.toThrow(BadRequestException);
  });
});
