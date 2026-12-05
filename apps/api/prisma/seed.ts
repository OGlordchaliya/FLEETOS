import { GpsIntegrationMode, PrismaClient, RoleCode } from '@prisma/client';
import { PermissionCode, ROLE_PERMISSIONS, Role } from '@fleetos/shared-types';

const ROLE_METADATA: Record<Role, { name: string; description: string }> = {
  [Role.PLATFORM_SUPER_ADMIN]: {
    name: 'Platform Super Admin',
    description: 'Audited platform-wide administration across FleetOS.',
  },
  [Role.ORG_OWNER]: {
    name: 'Organization Owner',
    description: 'Full administrative, billing, and operational control of an organization.',
  },
  [Role.ORG_ADMIN]: {
    name: 'Organization Admin',
    description: 'Organization user, fleet, and integration management excluding billing ownership.',
  },
  [Role.FLEET_MANAGER]: {
    name: 'Fleet Manager',
    description: 'Manages vehicles, drivers, trips, fuel, maintenance, documents, and reports.',
  },
  [Role.OPERATIONS_MANAGER]: {
    name: 'Operations Manager',
    description: 'Manages live operations, trips, geofences, alerts, and operational analytics.',
  },
  [Role.DISPATCHER]: {
    name: 'Dispatcher',
    description: 'Creates and assigns trips and monitors live vehicle tracking.',
  },
  [Role.MAINTENANCE_MANAGER]: {
    name: 'Maintenance Manager',
    description: 'Manages vehicle service schedules, repair records, and compliance documents.',
  },
  [Role.ACCOUNTANT]: {
    name: 'Accountant',
    description: 'Accesses fuel, maintenance, billing, and financial export reports.',
  },
  [Role.DRIVER]: {
    name: 'Driver',
    description: 'Views assigned vehicles and trips and updates own trip/fuel entries.',
  },
  [Role.VIEWER]: {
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

  for (const roleKey of Object.values(Role)) {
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
      integrationMode: GpsIntegrationMode.SIMULATOR,
      requiresApproval: false,
    },
    {
      code: 'GENERIC_WEBHOOK',
      name: 'Authorized Third-Party Telematics Webhook (HMAC-SHA256)',
      integrationMode: GpsIntegrationMode.GENERIC_WEBHOOK,
      requiresApproval: false,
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
  const prisma = new PrismaClient();
  try {
    await seedRbacCatalog(prisma);
    await seedGpsProviders(prisma);
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  void main();
}
