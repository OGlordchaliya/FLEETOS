import type { Prisma } from '@prisma/client';
import { Role, type AuthContext } from '@fleetos/shared-types';

export interface LinkedDriverScope {
  driverId: string | null;
  assignedVehicleIds: string[];
}

/**
 * Resolves the active Driver profile and currently assigned vehicles linked to `auth.userId`
 * inside a tenant transaction for `Role.DRIVER` horizontal access isolation (`AUDIT-NEW-40`).
 */
export async function resolveLinkedDriverScope(
  tx: Prisma.TransactionClient,
  auth: AuthContext,
): Promise<LinkedDriverScope> {
  if (typeof tx.driver?.findFirst !== 'function') {
    return { driverId: null, assignedVehicleIds: [] };
  }

  const driver = await tx.driver.findFirst({
    where: {
      organizationId: auth.organizationId,
      userId: auth.userId,
      archivedAt: null,
    },
    select: { id: true },
  });

  if (!driver) {
    return { driverId: null, assignedVehicleIds: [] };
  }

  let assignedVehicleIds: string[] = [];
  if (typeof tx.vehicleAssignment?.findMany === 'function') {
    const assignments = await tx.vehicleAssignment.findMany({
      where: {
        organizationId: auth.organizationId,
        driverId: driver.id,
        isActive: true,
      },
      select: { vehicleId: true },
    });
    assignedVehicleIds = assignments.map((a) => a.vehicleId);
  }

  return {
    driverId: driver.id,
    assignedVehicleIds,
  };
}

export function isRestrictedDriverCaller(auth: AuthContext): boolean {
  return auth.role === Role.DRIVER;
}
