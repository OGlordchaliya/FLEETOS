import type { ApiError } from '@fleetos/shared-types';

export const API_BASE_URL =
  process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

export const WS_BASE_URL =
  process.env.NEXT_PUBLIC_WS_URL ?? 'http://localhost:4000';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, string[]>;

  constructor(status: number, error: ApiError) {
    super(error.message);
    this.status = status;
    this.code = error.code;
    this.details = error.details;
  }
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  accessToken?: string | null;
  onTokenRefreshed?: (nextToken: string) => void;
}

export interface RefreshOutcomePayload {
  status?: string;
  accessToken?: string;
}

const REFRESH_COALESCE_TTL_MS = 5_000;

let sessionGeneration = 0;
let inflightRefresh: Promise<RefreshOutcomePayload | null> | null = null;
let lastRotatedAccessToken: {
  generation: number;
  staleAccessToken: string;
  freshAccessToken: string;
  rotatedAt: number;
} | null = null;

/**
 * Resets cached single-flight refresh state on explicit login/logout/org-switch
 * boundaries (and between isolated unit tests) so stale tokens cannot bleed across sessions.
 */
export function resetWebAuthRefreshState(): void {
  sessionGeneration += 1;
  inflightRefresh = null;
  lastRotatedAccessToken = null;
}

/**
 * Deduplicates concurrent POST /auth/refresh calls across `apiRequest`, `AuthProvider`,
 * and report downloads so parallel 401 responses never trigger refresh-token reuse revocation.
 */
export async function refreshWebSessionSingleFlight(
  staleAccessToken?: string | null,
): Promise<RefreshOutcomePayload | null> {
  if (
    staleAccessToken &&
    lastRotatedAccessToken &&
    lastRotatedAccessToken.generation === sessionGeneration &&
    lastRotatedAccessToken.staleAccessToken === staleAccessToken &&
    Date.now() - lastRotatedAccessToken.rotatedAt < REFRESH_COALESCE_TTL_MS
  ) {
    return { status: 'AUTHENTICATED', accessToken: lastRotatedAccessToken.freshAccessToken };
  }

  if (!inflightRefresh) {
    const startGeneration = sessionGeneration;
    inflightRefresh = (async () => {
      try {
        const refreshRes = await fetch(`${API_BASE_URL}/auth/refresh`, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          credentials: 'include',
          body: JSON.stringify({}),
          cache: 'no-store',
        });

        if (!refreshRes.ok) {
          return null;
        }

        const payload = (await refreshRes.json()) as RefreshOutcomePayload;
        if (
          payload.status === 'AUTHENTICATED' &&
          payload.accessToken &&
          staleAccessToken &&
          sessionGeneration === startGeneration
        ) {
          lastRotatedAccessToken = {
            generation: startGeneration,
            staleAccessToken,
            freshAccessToken: payload.accessToken,
            rotatedAt: Date.now(),
          };
        }
        return payload;
      } catch {
        return null;
      } finally {
        inflightRefresh = null;
      }
    })();
  }

  return inflightRefresh;
}

export async function refreshAccessTokenSingleFlight(
  staleAccessToken?: string | null,
): Promise<string | null> {
  const refreshed = await refreshWebSessionSingleFlight(staleAccessToken);
  if (refreshed?.status === 'AUTHENTICATED' && refreshed.accessToken) {
    return refreshed.accessToken;
  }
  return null;
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const execute = async (token?: string | null): Promise<Response> => {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers['Authorization'] = `Bearer ${token}`;
    }

    return fetch(`${API_BASE_URL}${path}`, {
      method: options.method ?? 'GET',
      headers,
      credentials: 'include',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
    });
  };

  let response = await execute(options.accessToken);

  if (response.status === 401 && options.accessToken && !path.startsWith('/auth/refresh')) {
    const nextToken = await refreshAccessTokenSingleFlight(options.accessToken);
    if (nextToken) {
      options.onTokenRefreshed?.(nextToken);
      response = await execute(nextToken);
    }
  }

  if (!response.ok) {
    let parsed: ApiError = {
      code: 'INTERNAL_ERROR',
      message: `Request failed with status ${response.status}`,
      timestamp: new Date().toISOString(),
    };
    try {
      const body = (await response.json()) as Partial<ApiError>;
      if (body.message) {
        parsed = {
          code: body.code ?? 'BAD_REQUEST',
          message: body.message,
          details: body.details,
          timestamp: body.timestamp ?? parsed.timestamp,
        };
      }
    } catch {
      // Keep fallback message
    }
    throw new ApiClientError(response.status, parsed);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  return (await response.json()) as T;
}
