import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type {
  LoginOutcome,
  LoginRequest,
  OrganizationSummary,
  PermissionCode,
  Role,
  UserSummary,
} from '@fleetos/shared-types';
import {
  clearTokens,
  loadTokens,
  mobileApiRequest,
  resetMobileAuthRefreshState,
  saveTokens,
} from './mobile-api';

export interface MobileSession {
  accessToken: string;
  refreshToken: string;
  user: UserSummary;
  activeOrganization: OrganizationSummary;
  role: Role;
  permissions: readonly PermissionCode[];
}

interface MobileAuthContextValue {
  session: MobileSession | null;
  loading: boolean;
  hasPermission: (permission: PermissionCode) => boolean;
  apiCall: <T>(
    path: string,
    options?: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown },
  ) => Promise<T>;
  login: (payload: LoginRequest) => Promise<LoginOutcome>;
  logout: () => Promise<void>;
}

const MobileAuthContext = createContext<MobileAuthContextValue | null>(null);

export function MobileAuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<MobileSession | null>(null);
  const [loading, setLoading] = useState(true);

  const hydrate = useCallback(async (accessToken: string, refreshToken: string) => {
    let effectiveAccess = accessToken;
    let effectiveRefresh = refreshToken;
    const me = await mobileApiRequest<{
      user: UserSummary;
      activeOrganization: OrganizationSummary;
      role: Role;
      permissions: readonly PermissionCode[];
    }>('/auth/me', {
      accessToken,
      refreshToken,
      onTokensRotated: async (nextAccess, nextRefresh) => {
        effectiveAccess = nextAccess;
        effectiveRefresh = nextRefresh;
        await saveTokens(nextAccess, nextRefresh);
      },
    });

    setSession({
      accessToken: effectiveAccess,
      refreshToken: effectiveRefresh,
      user: me.user,
      activeOrganization: me.activeOrganization,
      role: me.role,
      permissions: me.permissions,
    });
  }, []);

  useEffect(() => {
    let active = true;
    async function restore() {
      try {
        const { accessToken, refreshToken } = await loadTokens();
        if (accessToken && refreshToken && active) {
          await hydrate(accessToken, refreshToken);
        }
      } catch {
        await clearTokens();
        if (active) setSession(null);
      } finally {
        if (active) setLoading(false);
      }
    }
    void restore();
    return () => {
      active = false;
    };
  }, [hydrate]);

  const login = useCallback(
    async (payload: LoginRequest): Promise<LoginOutcome> => {
      resetMobileAuthRefreshState();
      const outcome = await mobileApiRequest<LoginOutcome>('/auth/login', {
        method: 'POST',
        body: payload,
      });
      if (outcome.status === 'AUTHENTICATED') {
        await saveTokens(outcome.accessToken, outcome.refreshToken);
        await hydrate(outcome.accessToken, outcome.refreshToken);
      }
      return outcome;
    },
    [hydrate],
  );

  const logout = useCallback(async () => {
    resetMobileAuthRefreshState();
    if (session) {
      try {
        await mobileApiRequest('/auth/logout', {
          method: 'POST',
          accessToken: session.accessToken,
        });
      } catch {
        // Proceed with local token wipe.
      }
    }
    await clearTokens();
    setSession(null);
  }, [session]);

  const apiCall = useCallback(
    async <T,>(
      path: string,
      options: { method?: 'GET' | 'POST' | 'PATCH' | 'DELETE'; body?: unknown } = {},
    ): Promise<T> => {
      return mobileApiRequest<T>(path, {
        ...options,
        accessToken: session?.accessToken ?? null,
        refreshToken: session?.refreshToken ?? null,
        onTokensRotated: async (nextAccess, nextRefresh) => {
          await saveTokens(nextAccess, nextRefresh);
          setSession((prev) =>
            prev ? { ...prev, accessToken: nextAccess, refreshToken: nextRefresh } : null,
          );
        },
      });
    },
    [session],
  );

  const hasPermission = useCallback(
    (permission: PermissionCode) => session?.permissions.includes(permission) ?? false,
    [session],
  );

  return (
    <MobileAuthContext.Provider
      value={{ session, loading, hasPermission, apiCall, login, logout }}
    >
      {children}
    </MobileAuthContext.Provider>
  );
}

export function useMobileAuth(): MobileAuthContextValue {
  const ctx = useContext(MobileAuthContext);
  if (!ctx) throw new Error('useMobileAuth must be used inside MobileAuthProvider');
  return ctx;
}
