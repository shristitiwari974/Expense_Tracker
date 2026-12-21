/**
 * HTTP client for the shared backend.
 * - Bearer access token from secure storage.
 * - On 401 `session_expired`: ONE refresh for all concurrent callers (single-flight), store both rotated
 *   tokens, retry the original request once. If the refresh fails the session is gone → onAuthLost().
 * - Every failure becomes an ApiError; `network: true` means the request may not have reached the server
 *   (callers must not assume success OR failure — creates are retried with the same Idempotency-Key).
 */
import { API_BASE_URL, API_PREFIX, REQUEST_TIMEOUT_MS } from '../config';
import { clearTokens, loadTokens, saveTokens, type Tokens } from '../auth/tokenStore';

export class ApiError extends Error {
  status: number;
  code: string;
  details: unknown;
  network: boolean;
  requestId?: string;

  constructor(opts: { status: number; code: string; message: string; details?: unknown; network?: boolean; requestId?: string }) {
    super(opts.message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.details = opts.details ?? null;
    this.network = opts.network ?? false;
    this.requestId = opts.requestId;
  }

  /** Retrying the exact same request later could succeed (offline, timeout, server hiccup). */
  get retryable(): boolean {
    return this.network || this.status >= 500 || this.status === 429;
  }

  /** Field → messages map for form display. */
  fieldErrors(): Record<string, string[]> {
    return (this.details && typeof this.details === 'object' ? this.details : {}) as Record<string, string[]>;
  }
}

type Query = Record<string, string | number | boolean | string[] | undefined | null>;

export type RequestOptions = {
  body?: unknown;
  query?: Query;
  idempotencyKey?: string;
  auth?: boolean;
  raw?: boolean; // return the Response text instead of JSON
  timeoutMs?: number; // override REQUEST_TIMEOUT_MS (e.g. AI chat)
};

let authLostHandler: ((reason: string) => void) | null = null;
export function onAuthLost(fn: ((reason: string) => void) | null): void {
  authLostHandler = fn;
}

let refreshing: Promise<Tokens | null> | null = null;

function buildUrl(path: string, query?: Query): string {
  const qs: string[] = [];
  for (const [k, v] of Object.entries(query ?? {})) {
    if (v === undefined || v === null || v === '') continue;
    for (const item of Array.isArray(v) ? v : [v]) qs.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(item))}`);
  }
  return `${API_BASE_URL}${API_PREFIX}${path}${qs.length ? `?${qs.join('&')}` : ''}`;
}

async function send(method: string, path: string, opts: RequestOptions, accessToken?: string): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
  try {
    return await fetch(buildUrl(path, opts.query), {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: controller.signal,
    });
  } catch (e) {
    const timedOut = (e as { name?: string })?.name === 'AbortError';
    throw new ApiError({
      status: 0,
      code: timedOut ? 'timeout' : 'network_error',
      message: timedOut ? 'The server took too long to respond.' : 'No connection to the server.',
      network: true,
    });
  } finally {
    clearTimeout(timer);
  }
}

async function toError(res: Response): Promise<ApiError> {
  let body: any = null;
  try {
    body = await res.json();
  } catch {
    /* non-JSON error */
  }
  const err = body?.error;
  return new ApiError({
    status: res.status,
    code: err?.code ?? `http_${res.status}`,
    message: err?.message ?? 'Something went wrong. Please try again.',
    details: err?.details,
    requestId: err?.request_id,
  });
}

async function refreshTokens(): Promise<Tokens | null> {
  if (!refreshing) {
    refreshing = (async () => {
      const current = await loadTokens();
      if (!current) return null;
      const res = await send('POST', '/auth/refresh', { body: { refresh_token: current.refresh_token } });
      if (res.ok) {
        const t = (await res.json()) as Tokens;
        await saveTokens(t);
        return t;
      }
      const err = await toError(res);
      if (err.code === 'refresh_superseded') return loadTokens(); // another request already rotated
      await clearTokens();
      authLostHandler?.(err.code);
      return null;
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

export async function request<T>(method: string, path: string, opts: RequestOptions = {}): Promise<T> {
  const useAuth = opts.auth !== false;
  let tokens = useAuth ? await loadTokens() : null;
  if (useAuth && !tokens) {
    throw new ApiError({ status: 401, code: 'unauthenticated', message: 'Please sign in.' });
  }
  let res = await send(method, path, opts, tokens?.access_token);
  if (useAuth && res.status === 401) {
    const err = await toError(res);
    if (err.code !== 'session_expired' && err.code !== 'unauthenticated') throw err;
    tokens = await refreshTokens();
    if (!tokens) throw new ApiError({ status: 401, code: 'session_expired', message: 'Your session has ended. Please sign in again.' });
    res = await send(method, path, opts, tokens.access_token);
    if (res.status === 401) {
      await clearTokens();
      authLostHandler?.('session_revoked');
      throw await toError(res);
    }
  }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  if (opts.raw) return (await res.text()) as T;
  return (await res.json()) as T;
}

export const api = {
  get: <T>(path: string, query?: Query) => request<T>('GET', path, { query }),
  post: <T>(path: string, body?: unknown, extra: Omit<RequestOptions, 'body'> = {}) => request<T>('POST', path, { ...extra, body }),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, { body }),
  del: <T>(path: string, query?: Query) => request<T>('DELETE', path, { query }),
};

/** Test hook. */
export function _resetClientState(): void {
  refreshing = null;
  authLostHandler = null;
}
