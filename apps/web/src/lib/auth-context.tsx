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
import {
  apiRequest,
  refreshWebSessionSingleFlight,
  resetWebAuthRefreshState,
  type ApiRequestOptions,
} from './api-client';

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
  applyAccessToken?: (nextToken: string) => void;
  login: (payload: LoginRequest) => Promise<LoginOutcome>;
  register: (payload: RegisterRequest) => Promise<LoginOutcome>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  switchOrganization: (organizationId: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const AUTH_SYNC_CHANNEL = 'fleetos-auth-sync';

function postAuthSyncEvent(type: 'org_switched' | 'logout'): void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(AUTH_SYNC_CHANNEL);
    channel.postMessage({ type });
    channel.close();
  } catch {
    // Non-fatal fallback when BroadcastChannel is unavailable/blocked
  }
}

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
      const outcome = await refreshWebSessionSingleFlight();
      if (outcome?.status === 'AUTHENTICATED' && outcome.accessToken) {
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

  useEffect(() => {
    if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
    let channel: BroadcastChannel | null = null;
    try {
      channel = new BroadcastChannel(AUTH_SYNC_CHANNEL);
      channel.onmessage = (event: MessageEvent<{ type?: string }>) => {
        if (event.data?.type === 'logout') {
          setSession(null);
        } else if (event.data?.type === 'org_switched') {
          // Re-hydrate from HTTP-only refresh cookie so sibling tabs never keep stale tenant state (zero tokens transmitted).
          void refreshSession();
        }
      };
    } catch {
      channel = null;
    }
    return () => {
      channel?.close();
    };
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
      resetWebAuthRefreshState();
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
      resetWebAuthRefreshState();
      const outcome = await apiRequest<LoginOutcome>('/auth/register', {
        method: 'POST',
        body: payload,
      });
      return applyLoginOutcome(outcome);
    },
    [applyLoginOutcome],
  );

  const logout = useCallback(async () => {
    resetWebAuthRefreshState();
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
    postAuthSyncEvent('logout');
  }, [session]);

  const switchOrganization = useCallback(
    async (organizationId: string) => {
      if (!session) return;
      resetWebAuthRefreshState();
      const res = await apiRequest<{ accessToken: string }>('/organizations/switch', {
        method: 'POST',
        body: { organizationId },
        accessToken: session.accessToken,
      });
      const next = await hydrateMe(res.accessToken);
      setSession(next);
      postAuthSyncEvent('org_switched');
    },
    [hydrateMe, session],
  );

  const applyAccessToken = useCallback((nextToken: string) => {
    setSession((prev) => (prev ? { ...prev, accessToken: nextToken } : null));
  }, []);

  const apiCall = useCallback(
    async <T,>(
      path: string,
      options: Omit<ApiRequestOptions, 'accessToken' | 'onTokenRefreshed'> = {},
    ): Promise<T> => {
      return apiRequest<T>(path, {
        ...options,
        accessToken: session?.accessToken ?? null,
        onTokenRefreshed: applyAccessToken,
      });
    },
    [applyAccessToken, session],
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
        applyAccessToken,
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
