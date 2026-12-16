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
    const refreshRes = await fetch(`${API_BASE_URL}/auth/refresh`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({}),
    });

    if (refreshRes.ok) {
      const refreshed = (await refreshRes.json()) as {
        status?: string;
        accessToken?: string;
      };
      if (refreshed.status === 'AUTHENTICATED' && refreshed.accessToken) {
        options.onTokenRefreshed?.(refreshed.accessToken);
        response = await execute(refreshed.accessToken);
      }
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
