import { SetMetadata } from '@nestjs/common';
import type { PermissionCode } from '@fleetos/shared-types';

export const REQUIRED_PERMISSIONS_KEY = 'fleetos:required_permissions';
export const REQUIRED_ANY_PERMISSIONS_KEY = 'fleetos:required_any_permissions';

export const RequirePermissions = (...permissions: PermissionCode[]) =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, permissions);

export const RequireAnyPermissions = (...permissions: PermissionCode[]) =>
  SetMetadata(REQUIRED_ANY_PERMISSIONS_KEY, permissions);
