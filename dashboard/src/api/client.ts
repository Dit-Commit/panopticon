/** Thin fetch wrapper: base /api, JSON in and out, throws ApiError with the server's {"error"} message. */
export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export type Query = Record<string, string | number | boolean | null | undefined>;

export function qs(params?: Query): string {
  if (!params) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

/**
 * Fired on any 401 from a dashboard route: the session ended (logout elsewhere, expiry, server
 * restart) or login was switched on. SessionGate listens and shows the sign-in page.
 */
export const UNAUTHORIZED_EVENT = 'panopticon:unauthorized';

type Init = Omit<RequestInit, 'body'> & {
  json?: unknown;
  /** A 401 here is an answer, not a lost session (wrong password, the session probe itself). */
  expect401?: boolean;
};

export async function api<T>(path: string, init: Init = {}): Promise<T> {
  const { json, headers, expect401, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      ...rest,
      headers: {
        Accept: 'application/json',
        ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: json !== undefined ? JSON.stringify(json) : undefined,
    });
  } catch {
    throw new ApiError(0, 'Cannot reach the server.');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    // non-JSON body
  }
  if (!res.ok) {
    if (res.status === 401 && !expect401 && typeof window !== 'undefined') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    const err = (body as { error?: unknown } | null)?.error;
    throw new ApiError(res.status, typeof err === 'string' ? err : `Request failed (${res.status})`);
  }
  return body as T;
}
