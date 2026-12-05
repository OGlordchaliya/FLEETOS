'use client';

import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type {
  LoginOutcome,
  LoginRequest,
  MembershipSummary,
  OrganizationSummary,
  PermissionCode,
  RegisterRequest,
  Role,
  UserSummary,
} from '@fleetos/shared-types';
import { apiRequest, type ApiRequestOptions } from './api-client';

export interface AuthSessionState {
  accessToken: string;
  user: UserSummary;
  activeOrganization: OrganizationSummary;
  role: Role;
  permissions: readonly PermissionCode[];
  memberships: MembershipSummary[];
}

interface AuthContextValue {
  session: AuthSessionState | null;
  loading: boolean;
  hasPermission: (permission: PermissionCode) => boolean;
  apiCall: <T>(path: string, options?: Omit<ApiRequestOptions, 'accessToken' | 'onTokenRefreshed'>) => Promise<T>;
  login: (payload: LoginRequest) => Promise<LoginOutcome>;
  register: (payload: RegisterRequest) => Promise<LoginOutcome>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  switchOrganization: (organizationId: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<AuthSessionState | null>(null);
  const [loading, setLoading] = useState(true);

  const hydrateMe = useCallback(async (token: string): Promise<AuthSessionState> => {
    const me = await apiRequest<{
      user: UserSummary;
      activeOrganization: OrganizationSummary;
      role: Role;
      permissions: readonly PermissionCode[];
      memberships: MembershipSummary[];
    }>('/auth/me', { accessToken: token });

    return {
      accessToken: token,
      user: me.user,
      activeOrganization: me.activeOrganization,
      role: me.role,
      permissions: me.permissions,
      memberships: me.memberships,
    };
  }, []);

  const refreshSession = useCallback(async () => {
    try {
      const outcome = await apiRequest<LoginOutcome>('/auth/refresh', {
        method: 'POST',
        body: {},
      });
      if (outcome.status === 'AUTHENTICATED') {
        const nextSession = await hydrateMe(outcome.accessToken);
        setSession(nextSession);
      } else {
        setSession(null);
      }
    } catch {
      setSession(null);
    } finally {
      setLoading(false);
    }
  }, [hydrateMe]);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const applyLoginOutcome = useCallback(
    async (outcome: LoginOutcome): Promise<LoginOutcome> => {
      if (outcome.status === 'AUTHENTICATED') {
        const full = await hydrateMe(outcome.accessToken);
        setSession(full);
      }
      return outcome;
    },
    [hydrateMe],
  );

  const login = useCallback(
    async (payload: LoginRequest): Promise<LoginOutcome> => {
      const outcome = await apiRequest<LoginOutcome>('/auth/login', {
        method: 'POST',
        body: payload,
      });
      return applyLoginOutcome(outcome);
    },
    [applyLoginOutcome],
  );

  const register = useCallback(
    async (payload: RegisterRequest): Promise<LoginOutcome> => {
      const outcome = await apiRequest<LoginOutcome>('/auth/register', {
        method: 'POST',
        body: payload,
      });
      return applyLoginOutcome(outcome);
    },
    [applyLoginOutcome],
  );

  const logout = useCallback(async () => {
    if (session?.accessToken) {
      try {
        await apiRequest('/auth/logout', {
          method: 'POST',
          accessToken: session.accessToken,
        });
      } catch {
        // Clear local session even if server session already expired.
      }
    }
    setSession(null);
  }, [session]);

  const switchOrganization = useCallback(
    async (organizationId: string) => {
      if (!session) return;
      const res = await apiRequest<{ accessToken: string }>('/organizations/switch', {
        method: 'POST',
        body: { organizationId },
        accessToken: session.accessToken,
      });
      const next = await hydrateMe(res.accessToken);
      setSession(next);
    },
    [hydrateMe, session],
  );

  const apiCall = useCallback(
    async <T,>(
      path: string,
      options: Omit<ApiRequestOptions, 'accessToken' | 'onTokenRefreshed'> = {},
    ): Promise<T> => {
      return apiRequest<T>(path, {
        ...options,
        accessToken: session?.accessToken ?? null,
        onTokenRefreshed: (nextToken) => {
          setSession((prev) => (prev ? { ...prev, accessToken: nextToken } : null));
        },
      });
    },
    [session],
  );

  const hasPermission = useCallback(
    (permission: PermissionCode): boolean => {
      return session?.permissions.includes(permission) ?? false;
    },
    [session],
  );

  return (
    <AuthContext.Provider
      value={{
        session,
        loading,
        hasPermission,
        apiCall,
        login,
        register,
        logout,
        refreshSession,
        switchOrganization,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
