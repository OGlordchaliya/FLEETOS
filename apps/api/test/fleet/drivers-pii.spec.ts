import { AuthContext, PermissionCode, Role } from '@fleetos/shared-types';
import { describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/audit/audit.service';
import { DriversService } from '../../src/drivers/drivers.service';
import { PrismaService } from '../../src/prisma/prisma.service';

describe('DriversService PII RBAC Protection', () => {
  const sampleDriverRow = {
    id: 'drv-1',
    organizationId: '11111111-1111-1111-1111-111111111111',
    employeeId: 'DRV-001',
    fullName: 'Rohan Sharma',
    phone: '+91-9876543210',
    email: 'rohan@acme.com',
    licenceNumber: 'MH1220210045678',
    licenceCategory: 'HGV',
    licenceExpiry: new Date('2029-05-01T00:00:00Z'),
    employmentStatus: 'ACTIVE',
    availabilityStatus: 'AVAILABLE',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };

  const mockPrisma = {
    runInTenantTransaction: vi.fn((_orgId: string, fn: (t: unknown) => Promise<unknown>) =>
      fn({
        driver: {
          findMany: vi.fn().mockResolvedValue([sampleDriverRow]),
        },
      }),
    ),
  } as unknown as PrismaService;

  const driversService = new DriversService(
    mockPrisma,
    { record: vi.fn() } as unknown as AuditService,
  );

  it('exposes PII fields when caller holds DRIVERS_PII_READ', async () => {
    const managerAuth: AuthContext = {
      userId: 'u-1',
      sessionId: 's-1',
      organizationId: sampleDriverRow.organizationId,
      email: 'fm@acme.com',
      role: Role.FLEET_MANAGER,
      permissions: [PermissionCode.DRIVERS_READ, PermissionCode.DRIVERS_PII_READ],
      isPlatformSuperAdmin: false,
    };

    const result = await driversService.list(managerAuth);
    expect(result[0]?.piiRedacted).toBe(false);
    expect(result[0]?.phone).toBe('+91-9876543210');
    expect(result[0]?.licenceNumber).toBe('MH1220210045678');
  });

  it('redacts phone, email, and licenceNumber when caller lacks DRIVERS_PII_READ', async () => {
    const dispatcherAuth: AuthContext = {
      userId: 'u-2',
      sessionId: 's-2',
      organizationId: sampleDriverRow.organizationId,
      email: 'disp@acme.com',
      role: Role.DISPATCHER,
      permissions: [PermissionCode.DRIVERS_READ],
      isPlatformSuperAdmin: false,
    };

    const result = await driversService.list(dispatcherAuth);
    expect(result[0]?.piiRedacted).toBe(true);
    expect(result[0]?.phone).toBeNull();
    expect(result[0]?.email).toBeNull();
    expect(result[0]?.licenceNumber).toBeNull();
    expect(result[0]?.fullName).toBe('Rohan Sharma');
  });
});
