import { describe, expect, it } from 'vitest';
import { hasPermission, PermissionCode, Role } from '@fleetos/shared-types';

describe('RBAC Permission Matrix', () => {
  it('restricts driver from sensitive admin, PII, billing, and audit permissions', () => {
    expect(hasPermission(Role.DRIVER, PermissionCode.TRIPS_READ)).toBe(true);
    expect(hasPermission(Role.DRIVER, PermissionCode.TRIPS_SELF_UPDATE)).toBe(true);
    expect(hasPermission(Role.DRIVER, PermissionCode.AUDIT_READ)).toBe(false);
    expect(hasPermission(Role.DRIVER, PermissionCode.USERS_MANAGE)).toBe(false);
    expect(hasPermission(Role.DRIVER, PermissionCode.BILLING_MANAGE)).toBe(false);
    expect(hasPermission(Role.DRIVER, PermissionCode.DRIVERS_PII_READ)).toBe(false);
  });

  it('restricts viewer to read-only operations', () => {
    expect(hasPermission(Role.VIEWER, PermissionCode.VEHICLES_READ)).toBe(true);
    expect(hasPermission(Role.VIEWER, PermissionCode.VEHICLES_WRITE)).toBe(false);
    expect(hasPermission(Role.VIEWER, PermissionCode.TRIPS_WRITE)).toBe(false);
    expect(hasPermission(Role.VIEWER, PermissionCode.INTEGRATIONS_MANAGE)).toBe(false);
  });

  it('grants accountant financial/report exports without vehicle write access', () => {
    expect(hasPermission(Role.ACCOUNTANT, PermissionCode.FUEL_READ)).toBe(true);
    expect(hasPermission(Role.ACCOUNTANT, PermissionCode.REPORTS_EXPORT)).toBe(true);
    expect(hasPermission(Role.ACCOUNTANT, PermissionCode.BILLING_READ)).toBe(true);
    expect(hasPermission(Role.ACCOUNTANT, PermissionCode.VEHICLES_WRITE)).toBe(false);
  });

  it('grants org owner full organizational control', () => {
    expect(hasPermission(Role.ORG_OWNER, PermissionCode.BILLING_MANAGE)).toBe(true);
    expect(hasPermission(Role.ORG_OWNER, PermissionCode.AUDIT_READ)).toBe(true);
    expect(hasPermission(Role.ORG_ADMIN, PermissionCode.BILLING_MANAGE)).toBe(false);
  });
});
