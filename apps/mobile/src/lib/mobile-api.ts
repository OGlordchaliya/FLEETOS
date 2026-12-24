import * as SecureStore from 'expo-secure-store';
import type { ApiError } from '@fleetos/shared-types';

export const MOBILE_API_BASE_URL =
  process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

const ACCESS_TOKEN_KEY = 'fleetos_access_token';
const REFRESH_TOKEN_KEY = 'fleetos_refresh_token';

export class MobileApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, error: ApiError) {
    super(error.message);
    this.status = status;
    this.code = error.code;
  }
}

export async function saveTokens(accessToken: string, refreshToken: string): Promise<void> {
  await Promise.all([
    SecureStore.setItemAsync(ACCESS_TOKEN_KEY, accessToken),
    SecureStore.setItemAsync(REFRESH_TOKEN_KEY, refreshToken),
  ]);
}

export async function loadTokens(): Promise<{ accessToken: string | null; refreshToken: string | null }> {
  const [accessToken, refreshToken] = await Promise.all([
    SecureStore.getItemAsync(ACCESS_TOKEN_KEY),
    SecureStore.getItemAsync(REFRESH_TOKEN_KEY),
  ]);
  return { accessToken, refreshToken };
}

export async function clearTokens(): Promise<void> {
  await Promise.all([
    SecureStore.deleteItemAsync(ACCESS_TOKEN_KEY),
    SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY),
  ]);
}

export interface RotatedMobileTokens {
  accessToken: string;
  refreshToken: string;
}

const MOBILE_REQUEST_TIMEOUT_MS = 10_000;
const MOBILE_REFRESH_COALESCE_TTL_MS = 5_000;

let mobileSessionGeneration = 0;
let inflightMobileRefresh: Promise<RotatedMobileTokens | null> | null = null;
let lastRotatedMobileTokens: {
  generation: number;
  staleRefreshToken: string;
  tokens: RotatedMobileTokens;
  rotatedAt: number;
} | null = null;

function createTimeoutFetchOptions(timeoutMs: number): {
  signal: AbortSignal | undefined;
  cleanup: () => void;
} {
  if (typeof AbortController === 'undefined') {
    return { signal: undefined, cleanup: () => {} };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

/**
 * Clears cached single-flight mobile refresh state on login/logout boundaries
 * and between isolated unit tests.
 */
export function resetMobileAuthRefreshState(): void {
  mobileSessionGeneration += 1;
  inflightMobileRefresh = null;
  lastRotatedMobileTokens = null;
}

/**
 * Coalesces concurrent /auth/refresh calls on React Native so simultaneous 401 responses
 * share one refresh-token rotation and never resend an already-spent token (AUDIT-NEW-03).
 */
export async function refreshMobileTokensSingleFlight(
  refreshToken: string,
  onTokensRotated?: (accessToken: string, refreshToken: string) => Promise<void>,
): Promise<RotatedMobileTokens | null> {
  if (
    lastRotatedMobileTokens &&
    lastRotatedMobileTokens.generation === mobileSessionGeneration &&
    lastRotatedMobileTokens.staleRefreshToken === refreshToken &&
    Date.now() - lastRotatedMobileTokens.rotatedAt < MOBILE_REFRESH_COALESCE_TTL_MS
  ) {
    return lastRotatedMobileTokens.tokens;
  }

  if (!inflightMobileRefresh) {
    const startGeneration = mobileSessionGeneration;
    inflightMobileRefresh = (async () => {
      const timeout = createTimeoutFetchOptions(MOBILE_REQUEST_TIMEOUT_MS);
      try {
        const refreshRes = await fetch(`${MOBILE_API_BASE_URL}/auth/refresh`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ refreshToken }),
          signal: timeout.signal,
        });

        if (!refreshRes.ok) {
          return null;
        }

        const refreshed = (await refreshRes.json()) as {
          status?: string;
          accessToken?: string;
          refreshToken?: string;
        };
        if (
          refreshed.status === 'AUTHENTICATED' &&
          refreshed.accessToken &&
          refreshed.refreshToken &&
          mobileSessionGeneration === startGeneration
        ) {
          const rotated: RotatedMobileTokens = {
            accessToken: refreshed.accessToken,
            refreshToken: refreshed.refreshToken,
          };
          lastRotatedMobileTokens = {
            generation: startGeneration,
            staleRefreshToken: refreshToken,
            tokens: rotated,
            rotatedAt: Date.now(),
          };
          await onTokensRotated?.(rotated.accessToken, rotated.refreshToken);
          return rotated;
        }
        return null;
      } catch {
        return null;
      } finally {
        timeout.cleanup();
        inflightMobileRefresh = null;
      }
    })();
  }

  return inflightMobileRefresh;
}

export async function mobileApiRequest<T>(
  path: string,
  options: {
    method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
    body?: unknown;
    accessToken?: string | null;
    refreshToken?: string | null;
    onTokensRotated?: (accessToken: string, refreshToken: string) => Promise<void>;
  } = {},
): Promise<T> {
  const execute = async (token?: string | null): Promise<Response> => {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers['Authorization'] = `Bearer ${token}`;

    const timeout = createTimeoutFetchOptions(MOBILE_REQUEST_TIMEOUT_MS);
    try {
      return await fetch(`${MOBILE_API_BASE_URL}${path}`, {
        method: options.method ?? 'GET',
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: timeout.signal,
      });
    } finally {
      timeout.cleanup();
    }
  };

  let res: Response;
  try {
    res = await execute(options.accessToken);
  } catch {
    throw new MobileApiError(0, {
      code: 'SERVICE_UNAVAILABLE',
      message: 'Network unavailable. Check connectivity and retry.',
      timestamp: new Date().toISOString(),
    });
  }

  if (res.status === 401 && options.refreshToken && !path.startsWith('/auth/refresh')) {
    const rotated = await refreshMobileTokensSingleFlight(
      options.refreshToken,
      options.onTokensRotated,
    );
    if (rotated) {
      try {
        res = await execute(rotated.accessToken);
      } catch {
        throw new MobileApiError(0, {
          code: 'SERVICE_UNAVAILABLE',
          message: 'Network unavailable. Check connectivity and retry.',
          timestamp: new Date().toISOString(),
        });
      }
    }
  }

  if (!res.ok) {
    let parsed: ApiError = {
      code: 'BAD_REQUEST',
      message: `Request failed (${res.status})`,
      timestamp: new Date().toISOString(),
    };
    try {
      const json = (await res.json()) as Partial<ApiError>;
      if (json.message) {
        parsed = {
          code: json.code ?? 'BAD_REQUEST',
          message: json.message,
          timestamp: json.timestamp ?? parsed.timestamp,
        };
      }
    } catch {
      // Keep default error shape.
    }
    throw new MobileApiError(res.status, parsed);
  }

  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}
