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

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const isTimestamp = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const isOptionalTimestamp = (value: unknown) => value == null || isTimestamp(value);
const isOptionalList = (value: unknown, match: (entry: unknown) => boolean) =>
  value == null || (Array.isArray(value) && value.every(match));
const inventoryPaths = new Set(['/agents', '/employees', '/ai-tools', '/mcp-servers', '/policies']);
const actions = new Set(['blocked', 'redacted', 'warned', 'logged']);

function isEvent(value: unknown) {
  return isRecord(value) && typeof value.event_id === 'string' && typeof value.event_type === 'string'
    && typeof value.seq === 'number' && Number.isFinite(value.seq)
    && typeof value.action_taken === 'string' && actions.has(value.action_taken)
    && isTimestamp(value.occurred_at) && isTimestamp(value.received_at)
    && isOptionalList(value.dlp_matches, (match) => isRecord(match) && typeof match.category === 'string')
    && isOptionalList(value.evidence, (item) => isRecord(item) && typeof item.detail === 'string');
}

function isAlert(value: unknown) {
  return isRecord(value) && isEvent(value.event) && isOptionalTimestamp(value.reviewed_at);
}

function isInventoryRecord(value: unknown) {
  return isRecord(value) && isOptionalTimestamp(value.first_seen) && isOptionalTimestamp(value.last_seen);
}

function validateGet(path: string, body: unknown, status: number) {
  const [route] = path.split('?');
  if (inventoryPaths.has(route) && (!Array.isArray(body) || !body.every(isInventoryRecord))) {
    throw new ApiError(status, 'The server returned an invalid inventory list.');
  }
  if (route === '/events' || route === '/alerts') {
    if (!isRecord(body) || !Array.isArray(body.items) || !(body.next_cursor === null || typeof body.next_cursor === 'string')) {
      throw new ApiError(status, 'The server returned an invalid list page.');
    }
    if (!body.items.every(route === '/events' ? isEvent : isAlert)) {
      throw new ApiError(status, 'The server returned an invalid event or alert record.');
    }
  }
  if ((route.startsWith('/events/') && !isEvent(body)) || (route.startsWith('/alerts/') && !isAlert(body))) {
    throw new ApiError(status, 'The server returned an invalid event or alert record.');
  }
  if (route === '/demo-mode' && (!isRecord(body) || typeof body.show_demo !== 'boolean')) {
    throw new ApiError(status, 'The server returned an invalid demo setting.');
  }
}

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
    body = JSON.parse(text);
  } catch {
    if (res.ok) throw new ApiError(res.status, 'The server returned invalid JSON.');
  }
  if (!res.ok) {
    if (res.status === 401 && !expect401 && typeof window !== 'undefined') window.dispatchEvent(new Event(UNAUTHORIZED_EVENT));
    const err = (body as { error?: unknown } | null)?.error;
    throw new ApiError(res.status, typeof err === 'string' ? err : `Request failed (${res.status})`);
  }
  if ((rest.method ?? 'GET').toUpperCase() === 'GET') validateGet(path, body, res.status);
  return body as T;
}
