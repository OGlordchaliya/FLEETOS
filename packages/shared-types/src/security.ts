/**
 * Role-Based Access Control (RBAC), permissions, and tenant security contracts.
 * Shared across FleetOS API, Web, and Mobile applications.
 */

export enum Role {
  PLATFORM_SUPER_ADMIN = 'PLATFORM_SUPER_ADMIN',
  ORG_OWNER = 'ORG_OWNER',
  ORG_ADMIN = 'ORG_ADMIN',
  FLEET_MANAGER = 'FLEET_MANAGER',
  OPERATIONS_MANAGER = 'OPERATIONS_MANAGER',
  DISPATCHER = 'DISPATCHER',
  MAINTENANCE_MANAGER = 'MAINTENANCE_MANAGER',
  DRIVER = 'DRIVER',
  ACCOUNTANT = 'ACCOUNTANT',
  VIEWER = 'VIEWER',
}

export enum PermissionCode {
  ORG_READ = 'org:read',
  ORG_MANAGE = 'org:manage',
  USERS_READ = 'users:read',
  USERS_MANAGE = 'users:manage',
  BILLING_READ = 'billing:read',
  BILLING_MANAGE = 'billing:manage',
  VEHICLES_READ = 'vehicles:read',
  VEHICLES_WRITE = 'vehicles:write',
  DRIVERS_READ = 'drivers:read',
  DRIVERS_PII_READ = 'drivers:pii:read',
  DRIVERS_WRITE = 'drivers:write',
  TRIPS_READ = 'trips:read',
  TRIPS_WRITE = 'trips:write',
  TRIPS_SELF_UPDATE = 'trips:self:update',
  TELEMETRY_READ = 'telemetry:read',
  GEOFENCES_READ = 'geofences:read',
  GEOFENCES_WRITE = 'geofences:write',
  FUEL_READ = 'fuel:read',
  FUEL_WRITE = 'fuel:write',
  MAINTENANCE_READ = 'maintenance:read',
  MAINTENANCE_WRITE = 'maintenance:write',
  DOCUMENTS_READ = 'documents:read',
  DOCUMENTS_WRITE = 'documents:write',
  ALERTS_READ = 'alerts:read',
  ALERTS_MANAGE = 'alerts:manage',
  REPORTS_READ = 'reports:read',
  REPORTS_EXPORT = 'reports:export',
  INTEGRATIONS_READ = 'integrations:read',
  INTEGRATIONS_MANAGE = 'integrations:manage',
  AUDIT_READ = 'audit:read',
  AI_QUERY = 'ai:query',
}

const ALL_ORG_PERMISSIONS: readonly PermissionCode[] = Object.values(PermissionCode);

export const ROLE_PERMISSIONS: Record<Role, readonly PermissionCode[]> = {
  [Role.PLATFORM_SUPER_ADMIN]: ALL_ORG_PERMISSIONS,
  [Role.ORG_OWNER]: ALL_ORG_PERMISSIONS,
  [Role.ORG_ADMIN]: ALL_ORG_PERMISSIONS.filter((p) => p !== PermissionCode.BILLING_MANAGE),
  [Role.FLEET_MANAGER]: [
    PermissionCode.ORG_READ,
    PermissionCode.USERS_READ,
    PermissionCode.VEHICLES_READ,
    PermissionCode.VEHICLES_WRITE,
    PermissionCode.DRIVERS_READ,
    PermissionCode.DRIVERS_PII_READ,
    PermissionCode.DRIVERS_WRITE,
    PermissionCode.TRIPS_READ,
    PermissionCode.TRIPS_WRITE,
    PermissionCode.TELEMETRY_READ,
    PermissionCode.GEOFENCES_READ,
    PermissionCode.GEOFENCES_WRITE,
    PermissionCode.FUEL_READ,
    PermissionCode.FUEL_WRITE,
    PermissionCode.MAINTENANCE_READ,
    PermissionCode.MAINTENANCE_WRITE,
    PermissionCode.DOCUMENTS_READ,
    PermissionCode.DOCUMENTS_WRITE,
    PermissionCode.ALERTS_READ,
    PermissionCode.ALERTS_MANAGE,
    PermissionCode.REPORTS_READ,
    PermissionCode.REPORTS_EXPORT,
    PermissionCode.INTEGRATIONS_READ,
    PermissionCode.AI_QUERY,
  ],
  [Role.OPERATIONS_MANAGER]: [
    PermissionCode.ORG_READ,
    PermissionCode.VEHICLES_READ,
    PermissionCode.DRIVERS_READ,
    PermissionCode.TRIPS_READ,
    PermissionCode.TRIPS_WRITE,
    PermissionCode.TELEMETRY_READ,
    PermissionCode.GEOFENCES_READ,
    PermissionCode.GEOFENCES_WRITE,
    PermissionCode.FUEL_READ,
    PermissionCode.MAINTENANCE_READ,
    PermissionCode.DOCUMENTS_READ,
    PermissionCode.ALERTS_READ,
    PermissionCode.ALERTS_MANAGE,
    PermissionCode.REPORTS_READ,
    PermissionCode.REPORTS_EXPORT,
    PermissionCode.AI_QUERY,
  ],
  [Role.DISPATCHER]: [
    PermissionCode.ORG_READ,
    PermissionCode.VEHICLES_READ,
    PermissionCode.DRIVERS_READ,
    PermissionCode.TRIPS_READ,
    PermissionCode.TRIPS_WRITE,
    PermissionCode.TELEMETRY_READ,
    PermissionCode.GEOFENCES_READ,
    PermissionCode.ALERTS_READ,
    PermissionCode.AI_QUERY,
  ],
  [Role.MAINTENANCE_MANAGER]: [
    PermissionCode.ORG_READ,
    PermissionCode.VEHICLES_READ,
    PermissionCode.VEHICLES_WRITE,
    PermissionCode.MAINTENANCE_READ,
    PermissionCode.MAINTENANCE_WRITE,
    PermissionCode.FUEL_READ,
    PermissionCode.DOCUMENTS_READ,
    PermissionCode.DOCUMENTS_WRITE,
    PermissionCode.ALERTS_READ,
    PermissionCode.ALERTS_MANAGE,
    PermissionCode.REPORTS_READ,
  ],
  [Role.ACCOUNTANT]: [
    PermissionCode.ORG_READ,
    PermissionCode.BILLING_READ,
    PermissionCode.VEHICLES_READ,
    PermissionCode.FUEL_READ,
    PermissionCode.FUEL_WRITE,
    PermissionCode.MAINTENANCE_READ,
    PermissionCode.DOCUMENTS_READ,
    PermissionCode.REPORTS_READ,
    PermissionCode.REPORTS_EXPORT,
  ],
  [Role.DRIVER]: [
    PermissionCode.ORG_READ,
    PermissionCode.VEHICLES_READ,
    PermissionCode.TRIPS_READ,
    PermissionCode.TRIPS_SELF_UPDATE,
    PermissionCode.FUEL_WRITE,
    PermissionCode.DOCUMENTS_READ,
    PermissionCode.ALERTS_READ,
  ],
  [Role.VIEWER]: [
    PermissionCode.ORG_READ,
    PermissionCode.VEHICLES_READ,
    PermissionCode.DRIVERS_READ,
    PermissionCode.TRIPS_READ,
    PermissionCode.TELEMETRY_READ,
    PermissionCode.GEOFENCES_READ,
    PermissionCode.FUEL_READ,
    PermissionCode.MAINTENANCE_READ,
    PermissionCode.ALERTS_READ,
    PermissionCode.REPORTS_READ,
  ],
};

export function getPermissionsForRole(role: Role): readonly PermissionCode[] {
  return ROLE_PERMISSIONS[role];
}

export function hasPermission(role: Role, permission: PermissionCode): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

export function hasAllPermissions(
  role: Role,
  required: readonly PermissionCode[],
): boolean {
  const granted = ROLE_PERMISSIONS[role];
  return required.every((perm) => granted.includes(perm));
}

export interface TenantContext {
  organizationId: string;
}

export interface AuthContext extends TenantContext {
  userId: string;
  sessionId: string;
  email: string;
  role: Role;
  permissions: readonly PermissionCode[];
  isPlatformSuperAdmin: boolean;
}
