import React from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PermissionCode, Role } from '@fleetos/shared-types';
import { apiRequest, resetWebAuthRefreshState } from '../src/lib/api-client';
import { AuthProvider, useAuth } from '../src/lib/auth-context';

class MockBroadcastChannel {
  static instances: MockBroadcastChannel[] = [];
  readonly name: string;
  onmessage: ((event: MessageEvent) => void) | null = null;
  posted: unknown[] = [];

  constructor(name: string) {
    this.name = name;
    MockBroadcastChannel.instances.push(this);
  }
  postMessage(msg: unknown) {
    this.posted.push(msg);
  }
  close() {
    // noop
  }
}

function Probe() {
  const { session, switchOrganization, logout } = useAuth();
  return (
    <div>
      <span data-testid="org-id">{session?.activeOrganization.id ?? 'none'}</span>
      <button onClick={() => void switchOrganization('org-b')}>Switch</button>
      <button onClick={() => void logout()}>Logout</button>
    </div>
  );
}

describe('AuthProvider Cross-Tab Sync (G-03)', () => {
  afterEach(() => {
    cleanup();
    MockBroadcastChannel.instances = [];
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('broadcasts org_switched and logout signals without leaking tokens, and re-hydrates sibling tabs', async () => {
    vi.stubGlobal('BroadcastChannel', MockBroadcastChannel);
    const makeMe = (orgId: string) => ({
      user: {
        id: 'u-1',
        email: 'owner@acme.test',
        fullName: 'Owner',
        phone: null,
        mfaEnabled: false,
        emailVerified: true,
        isPlatformSuperAdmin: false,
      },
      activeOrganization: {
        id: orgId,
        name: orgId === 'org-a' ? 'Org A' : 'Org B',
        slug: orgId,
        timezone: 'UTC',
        currency: 'USD',
        distanceUnit: 'KM',
      },
      role: Role.ORG_OWNER,
      permissions: [PermissionCode.ORG_READ],
      memberships: [],
    });

    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/auth/refresh')) {
        return new Response(
          JSON.stringify({ status: 'AUTHENTICATED', accessToken: 'tok-refresh' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/organizations/switch')) {
        return new Response(JSON.stringify({ accessToken: 'tok-org-b' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/auth/me')) {
        const currentOrg = fetchMock.mock.calls.some((c) => String(c[0]).endsWith('/organizations/switch'))
          ? 'org-b'
          : 'org-a';
        return new Response(JSON.stringify(makeMe(currentOrg)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('org-id').textContent).toBe('org-a'));

    await act(async () => {
      screen.getByRole('button', { name: 'Switch' }).click();
    });

    await waitFor(() => expect(screen.getByTestId('org-id').textContent).toBe('org-b'));
    const postedSwitch = MockBroadcastChannel.instances.flatMap((i) => i.posted);
    expect(postedSwitch).toContainEqual({ type: 'org_switched' });
    expect(JSON.stringify(postedSwitch)).not.toContain('tok-org-b');

    // Simulate incoming logout event from another tab
    const listenerChannel = MockBroadcastChannel.instances[0]!;
    await act(async () => {
      listenerChannel.onmessage?.(new MessageEvent('message', { data: { type: 'logout' } }));
    });
    expect(screen.getByTestId('org-id').textContent).toBe('none');
  });

  it('AUDIT-NEW-02: deduplicates concurrent 401 refresh calls in apiRequest into one /auth/refresh flight', async () => {
    resetWebAuthRefreshState();
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).endsWith('/auth/refresh')) {
        refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 15));
        return new Response(
          JSON.stringify({ status: 'AUTHENTICATED', accessToken: 'rotated-tok-1' }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (authHeader !== 'Bearer rotated-tok-1') {
        return new Response(JSON.stringify({ code: 'UNAUTHORIZED', message: 'Expired' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true, path: String(url) }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const refreshedTokens: string[] = [];
    const results = await Promise.all([
      apiRequest<{ ok: boolean }>('/vehicles', {
        accessToken: 'stale-tok-1',
        onTokenRefreshed: (t) => refreshedTokens.push(t),
      }),
      apiRequest<{ ok: boolean }>('/drivers', {
        accessToken: 'stale-tok-1',
        onTokenRefreshed: (t) => refreshedTokens.push(t),
      }),
      apiRequest<{ ok: boolean }>('/alerts', {
        accessToken: 'stale-tok-1',
        onTokenRefreshed: (t) => refreshedTokens.push(t),
      }),
    ]);

    expect(results.every((r) => r.ok)).toBe(true);
    expect(refreshCalls).toBe(1);
    expect(refreshedTokens).toEqual(['rotated-tok-1', 'rotated-tok-1', 'rotated-tok-1']);
    resetWebAuthRefreshState();
  });
});
