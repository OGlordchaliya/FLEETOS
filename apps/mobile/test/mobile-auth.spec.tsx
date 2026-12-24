import React from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PermissionCode, Role } from '@fleetos/shared-types';

const secureStore = vi.hoisted(() => {
  const store = new Map<string, string>();
  return {
    store,
    setItemAsync: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
    deleteItemAsync: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  };
});

vi.mock('expo-secure-store', () => ({
  setItemAsync: secureStore.setItemAsync,
  getItemAsync: secureStore.getItemAsync,
  deleteItemAsync: secureStore.deleteItemAsync,
}));

import {
  MobileApiError,
  mobileApiRequest,
  resetMobileAuthRefreshState,
} from '../src/lib/mobile-api';
import { MobileAuthProvider, useMobileAuth } from '../src/lib/mobile-auth-context';

function MobileSessionProbe() {
  const { session, loading } = useMobileAuth();
  if (loading) return <span>loading</span>;
  return (
    <div>
      <span data-testid="mob-access">{session?.accessToken ?? 'none'}</span>
      <span data-testid="mob-refresh">{session?.refreshToken ?? 'none'}</span>
    </div>
  );
}

describe('Mobile Refresh-Token Single-Flight Concurrency & Hydration (AUDIT-NEW-03)', () => {
  beforeEach(() => {
    resetMobileAuthRefreshState();
    secureStore.store.clear();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetMobileAuthRefreshState();
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('coalesces concurrent 401 refreshes into a single /auth/refresh flight and prevents stale-token reuse on staggered callers', async () => {
    let refreshCount = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/auth/refresh')) {
        refreshCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return new Response(
          JSON.stringify({
            status: 'AUTHENTICATED',
            accessToken: 'mob-access-2',
            refreshToken: 'mob-refresh-2',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (authHeader !== 'Bearer mob-access-2') {
        return new Response(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, endpoint: String(url) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const rotations: Array<[string, string]> = [];
    const onTokensRotated = async (nextA: string, nextR: string) => {
      rotations.push([nextA, nextR]);
    };

    const parallel = await Promise.all([
      mobileApiRequest<{ ok: boolean }>('/vehicles', {
        accessToken: 'mob-access-1',
        refreshToken: 'mob-refresh-1',
        onTokensRotated,
      }),
      mobileApiRequest<{ ok: boolean }>('/alerts', {
        accessToken: 'mob-access-1',
        refreshToken: 'mob-refresh-1',
        onTokensRotated,
      }),
    ]);
    expect(parallel.every((r) => r.ok)).toBe(true);
    expect(refreshCount).toBe(1);
    expect(rotations).toEqual([['mob-access-2', 'mob-refresh-2']]);

    // Staggered third request still holding spent mob-refresh-1 in React closure reuses coalesced rotation cleanly.
    const staggered = await mobileApiRequest<{ ok: boolean }>('/drivers', {
      accessToken: 'mob-access-1',
      refreshToken: 'mob-refresh-1',
      onTokensRotated,
    });
    expect(staggered.ok).toBe(true);
    expect(refreshCount).toBe(1);

    // Explicit auth boundary reset clears coalescing state for a fresh session.
    resetMobileAuthRefreshState();
    const afterReset = await mobileApiRequest<{ ok: boolean }>('/trips', {
      accessToken: 'mob-access-3',
      refreshToken: 'mob-refresh-1',
      onTokensRotated,
    });
    expect(afterReset.ok).toBe(true);
    expect(refreshCount).toBe(2);
  });

  it('handles network errors during /auth/refresh gracefully without throwing unhandled rejection', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).endsWith('/auth/refresh')) {
        throw new TypeError('Network request failed');
      }
      return new Response(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Expired' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      mobileApiRequest('/vehicles', {
        accessToken: 'mob-expired',
        refreshToken: 'mob-refresh-err',
      }),
    ).rejects.toBeInstanceOf(MobileApiError);
  });

  it('MobileAuthProvider startup hydrate() passes onTokensRotated, saves rotated tokens, and updates session state', async () => {
    secureStore.store.set('fleetos_access_token', 'boot-expired-access');
    secureStore.store.set('fleetos_refresh_token', 'boot-refresh-1');

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/auth/refresh')) {
        return new Response(
          JSON.stringify({
            status: 'AUTHENTICATED',
            accessToken: 'boot-access-2',
            refreshToken: 'boot-refresh-2',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (authHeader !== 'Bearer boot-access-2') {
        return new Response(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(
        JSON.stringify({
          user: {
            id: 'u-mob',
            email: 'driver@acme.test',
            fullName: 'Driver',
            phone: null,
            mfaEnabled: false,
            emailVerified: true,
            isPlatformSuperAdmin: false,
          },
          activeOrganization: {
            id: 'org-mob',
            name: 'Acme Fleet',
            slug: 'acme',
            timezone: 'UTC',
            currency: 'USD',
            distanceUnit: 'KM',
          },
          role: Role.DRIVER,
          permissions: [PermissionCode.VEHICLES_READ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <MobileAuthProvider>
        <MobileSessionProbe />
      </MobileAuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('mob-access').textContent).toBe('boot-access-2');
      expect(screen.getByTestId('mob-refresh').textContent).toBe('boot-refresh-2');
    });
    expect(secureStore.setItemAsync).toHaveBeenCalledWith('fleetos_access_token', 'boot-access-2');
    expect(secureStore.setItemAsync).toHaveBeenCalledWith('fleetos_refresh_token', 'boot-refresh-2');
  });
});
