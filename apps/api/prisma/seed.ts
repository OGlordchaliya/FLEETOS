import prismaPkg from '@prisma/client';
import sharedTypes from '@fleetos/shared-types';
import type { GpsIntegrationMode, PrismaClient, RoleCode } from '@prisma/client';
import type { Role } from '@fleetos/shared-types';

const { GpsIntegrationMode: GpsModeEnum, PrismaClient: PrismaClientCtor } = prismaPkg;
const { PermissionCode, ROLE_PERMISSIONS, Role: RoleEnum } = sharedTypes;

const ROLE_METADATA: Record<Role, { name: string; description: string }> = {
  [RoleEnum.PLATFORM_SUPER_ADMIN]: {
    name: 'Platform Super Admin',
    description: 'Audited platform-wide administration across FleetOS.',
  },
  [RoleEnum.ORG_OWNER]: {
    name: 'Organization Owner',
    description: 'Full administrative, billing, and operational control of an organization.',
  },
  [RoleEnum.ORG_ADMIN]: {
    name: 'Organization Admin',
    description: 'Organization user, fleet, and integration management excluding billing ownership.',
  },
  [RoleEnum.FLEET_MANAGER]: {
    name: 'Fleet Manager',
    description: 'Manages vehicles, drivers, trips, fuel, maintenance, documents, and reports.',
  },
  [RoleEnum.OPERATIONS_MANAGER]: {
    name: 'Operations Manager',
    description: 'Manages live operations, trips, geofences, alerts, and operational analytics.',
  },
  [RoleEnum.DISPATCHER]: {
    name: 'Dispatcher',
    description: 'Creates and assigns trips and monitors live vehicle tracking.',
  },
  [RoleEnum.MAINTENANCE_MANAGER]: {
    name: 'Maintenance Manager',
    description: 'Manages vehicle service schedules, repair records, and compliance documents.',
  },
  [RoleEnum.ACCOUNTANT]: {
    name: 'Accountant',
    description: 'Accesses fuel, maintenance, billing, and financial export reports.',
  },
  [RoleEnum.DRIVER]: {
    name: 'Driver',
    description: 'Views assigned vehicles and trips and updates own trip/fuel entries.',
  },
  [RoleEnum.VIEWER]: {
    name: 'Viewer',
    description: 'Read-only access to authorized fleet dashboards and reports.',
  },
};

export async function seedRbacCatalog(prisma: PrismaClient): Promise<void> {
  const permissionMap = new Map<string, string>();

  for (const code of Object.values(PermissionCode)) {
    const parts = code.split(':');
    const resource = parts[0] ?? 'general';
    const action = parts.slice(1).join(':') || 'read';
    const record = await prisma.permission.upsert({
      where: { code },
      update: { resource, action },
      create: {
        code,
        resource,
        action,
        description: `Allows ${action} on ${resource}`,
      },
    });
    permissionMap.set(code, record.id);
  }

  for (const roleKey of Object.values(RoleEnum)) {
    const meta = ROLE_METADATA[roleKey];
    const roleCode = roleKey as unknown as RoleCode;
    const role = await prisma.role.upsert({
      where: { code: roleCode },
      update: { name: meta.name, description: meta.description },
      create: {
        code: roleCode,
        name: meta.name,
        description: meta.description,
        isSystem: true,
      },
    });

    const permissions = ROLE_PERMISSIONS[roleKey];
    for (const permCode of permissions) {
      const permissionId = permissionMap.get(permCode);
      if (!permissionId) continue;

      await prisma.rolePermission.upsert({
        where: {
          roleId_permissionId: {
            roleId: role.id,
            permissionId,
          },
        },
        update: {},
        create: {
          roleId: role.id,
          permissionId,
        },
      });
    }
  }
}

async function seedGpsProviders(prisma: PrismaClient): Promise<void> {
  const providers: Array<{
    code: string;
    name: string;
    integrationMode: GpsIntegrationMode;
    requiresApproval: boolean;
  }> = [
    {
      code: 'SIMULATOR',
      name: 'FleetOS Development GPS Simulator',
      integrationMode: GpsModeEnum.SIMULATOR,
      requiresApproval: false,
    },
    {
      code: 'GENERIC_WEBHOOK',
      name: 'Authorized Third-Party Telematics Webhook (HMAC-SHA256)',
      integrationMode: GpsModeEnum.GENERIC_WEBHOOK,
      requiresApproval: false,
    },
    {
      code: 'THIRD_PARTY_WEBHOOK',
      name: 'Provider-Signed Webhook Adapter (x-webhook-signature + timestamp)',
      integrationMode: GpsModeEnum.THIRD_PARTY_HARDWARE,
      requiresApproval: false,
    },
    {
      code: 'SAMSARA',
      name: 'Samsara Telematics API v2 (Adapter Implemented — Live Sandbox Pending)',
      integrationMode: GpsModeEnum.OEM_TELEMATICS,
      requiresApproval: true,
    },
    {
      code: 'GEOTAB',
      name: 'MyGeotab JSON-RPC API (Adapter Implemented — Live Sandbox Pending)',
      integrationMode: GpsModeEnum.OEM_TELEMATICS,
      requiresApproval: true,
    },
  ];

  for (const p of providers) {
    await prisma.gpsProvider.upsert({
      where: { code: p.code },
      update: { name: p.name, integrationMode: p.integrationMode },
      create: p,
    });
  }
}

async function main(): Promise<void> {
  const prisma = new PrismaClientCtor();
  try {
    await seedRbacCatalog(prisma);
    await seedGpsProviders(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

const invokedScript = (process.argv[1] ?? '').replace(/\\/g, '/');
if (invokedScript.endsWith('/seed.ts') || invokedScript.endsWith('/seed.js')) {
  void main().catch((error: unknown) => {
    console.error('Database seed failed:', error);
    process.exitCode = 1;
  });
}
