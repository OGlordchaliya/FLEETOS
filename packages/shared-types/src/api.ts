import type { Role, PermissionCode } from './security.js';

export type ApiErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'TENANT_ISOLATION_VIOLATION'
  | 'MFA_REQUIRED'
  | 'ACCOUNT_LOCKED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'RATE_LIMITED'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface ApiError {
  code: ApiErrorCode;
  message: string;
  details?: Record<string, string[]>;
  requestId?: string;
  timestamp: string;
}

export type ApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; error: ApiError };

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface UserSummary {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  mfaEnabled: boolean;
  emailVerified: boolean;
  isPlatformSuperAdmin: boolean;
}

export interface OrganizationSummary {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  currency: string;
  distanceUnit: 'KM' | 'MI';
}

export interface MembershipSummary {
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  role: Role;
  permissions: readonly PermissionCode[];
}

export type LoginOutcome =
  | {
      status: 'AUTHENTICATED';
      accessToken: string;
      refreshToken: string;
      expiresInSeconds: number;
      user: UserSummary;
      activeOrganization: OrganizationSummary;
      role: Role;
      permissions: readonly PermissionCode[];
    }
  | {
      status: 'MFA_REQUIRED';
      mfaChallengeToken: string;
    };

export interface RegisterRequest {
  email: string;
  password: string;
  fullName: string;
  phone?: string;
  organizationName: string;
  timezone?: string;
}

export interface LoginRequest {
  email: string;
  password: string;
  totpCode?: string;
}

export interface RefreshSessionRequest {
  refreshToken?: string;
}

export interface MfaSetupResponse {
  otpauthUri: string;
  manualEntryKey: string;
}

export interface AuditLogSummary {
  id: string;
  organizationId: string | null;
  actorUserId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  ipAddress: string | null;
  createdAt: string;
}
