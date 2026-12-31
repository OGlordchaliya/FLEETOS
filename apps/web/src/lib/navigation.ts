import { PermissionCode } from '@fleetos/shared-types';

export interface NavItem {
  id: string;
  label: string;
  href: string;
  requiredPermission?: PermissionCode;
  superAdminOnly?: boolean;
  group: 'operations' | 'fleet' | 'intelligence' | 'admin';
}

export const FLEETOS_NAVIGATION: readonly NavItem[] = [
  { id: 'overview', label: 'Overview', href: '/', group: 'operations' },
  {
    id: 'inbox',
    label: 'Operations Inbox',
    href: '/inbox',
    requiredPermission: PermissionCode.ORG_READ,
    group: 'operations',
  },
  {
    id: 'live-tracking',
    label: 'Live Tracking',
    href: '/live-tracking',
    requiredPermission: PermissionCode.TELEMETRY_READ,
    group: 'operations',
  },
  {
    id: 'vehicles',
    label: 'Vehicles',
    href: '/vehicles',
    requiredPermission: PermissionCode.VEHICLES_READ,
    group: 'fleet',
  },
  {
    id: 'drivers',
    label: 'Drivers',
    href: '/drivers',
    requiredPermission: PermissionCode.DRIVERS_READ,
    group: 'fleet',
  },
  {
    id: 'trips',
    label: 'Trips',
    href: '/trips',
    requiredPermission: PermissionCode.TRIPS_READ,
    group: 'operations',
  },
  {
    id: 'routes',
    label: 'Routes',
    href: '/routes',
    requiredPermission: PermissionCode.TRIPS_READ,
    group: 'operations',
  },
  {
    id: 'geofencing',
    label: 'Geofencing',
    href: '/geofencing',
    requiredPermission: PermissionCode.GEOFENCES_READ,
    group: 'operations',
  },
  {
    id: 'fuel',
    label: 'Fuel Management',
    href: '/fuel',
    requiredPermission: PermissionCode.FUEL_READ,
    group: 'fleet',
  },
  {
    id: 'maintenance',
    label: 'Maintenance',
    href: '/maintenance',
    requiredPermission: PermissionCode.MAINTENANCE_READ,
    group: 'fleet',
  },
  {
    id: 'alerts',
    label: 'Alerts',
    href: '/alerts',
    requiredPermission: PermissionCode.ALERTS_READ,
    group: 'operations',
  },
  {
    id: 'reports',
    label: 'Reports',
    href: '/reports',
    requiredPermission: PermissionCode.REPORTS_READ,
    group: 'intelligence',
  },
  {
    id: 'analytics',
    label: 'Analytics',
    href: '/analytics',
    requiredPermission: PermissionCode.REPORTS_READ,
    group: 'intelligence',
  },
  {
    id: 'documents',
    label: 'Documents',
    href: '/documents',
    requiredPermission: PermissionCode.DOCUMENTS_READ,
    group: 'fleet',
  },
  {
    id: 'imports',
    label: 'Data Imports',
    href: '/imports',
    requiredPermission: PermissionCode.ORG_READ,
    group: 'fleet',
  },
  {
    id: 'users',
    label: 'Users and Permissions',
    href: '/users',
    requiredPermission: PermissionCode.USERS_READ,
    group: 'admin',
  },
  {
    id: 'integrations',
    label: 'Integrations',
    href: '/integrations',
    requiredPermission: PermissionCode.INTEGRATIONS_READ,
    group: 'admin',
  },
  {
    id: 'ai-assistant',
    label: 'AI Assistant',
    href: '/ai-assistant',
    requiredPermission: PermissionCode.AI_QUERY,
    group: 'intelligence',
  },
  {
    id: 'settings',
    label: 'Settings',
    href: '/settings',
    requiredPermission: PermissionCode.ORG_READ,
    group: 'admin',
  },
  {
    id: 'admin',
    label: 'Super Admin',
    href: '/admin',
    superAdminOnly: true,
    group: 'admin',
  },
];
