import { _resetClientState, api, ApiError, onAuthLost, request } from '../src/api/client';
import { _resetTokenCache, loadTokens, saveTokens, type Tokens } from '../src/auth/tokenStore';

const tokens = (n: number): Tokens => ({
  access_token: `at_${n}`, refresh_token: `rt_${n}`, session_id: 's', access_expires_at: '', refresh_expires_at: '',
});

type Call = { url: string; init: RequestInit };
let calls: Call[];
let handler: (c: Call) => Promise<Response> | Response;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const err = (status: number, code: string) => json(status, { error: { code, message: code, request_id: 'r1' } });
const headers = (c: Call) => c.init.headers as Record<string, string>;

beforeEach(async () => {
  calls = [];
  _resetClientState();
  _resetTokenCache();
  (globalThis as { fetch: unknown }).fetch = jest.fn((url: string, init: RequestInit) => {
    const c = { url, init };
    calls.push(c);
    return Promise.resolve(handler(c));
  });
  await saveTokens(tokens(1));
});

describe('API client', () => {
  it('sends the bearer token and Idempotency-Key, JSON body', async () => {
    handler = () => json(201, { ok: true });
    await api.post('/transactions', { amount: '1.00' }, { idempotencyKey: 'k-1' });
    expect(headers(calls[0]).Authorization).toBe('Bearer at_1');
    expect(headers(calls[0])['Idempotency-Key']).toBe('k-1');
    expect(calls[0].init.body).toBe('{"amount":"1.00"}');
    expect(calls[0].url).toMatch(/\/api\/v1\/transactions$/);
  });

  it('encodes query params, repeats arrays, drops empties', async () => {
    handler = () => json(200, { items: [], next_cursor: null });
    await api.get('/transactions', { q: 'tea & coffee', type: ['expense', 'refund'], merchant: '', tag: undefined });
    expect(calls[0].url).toContain('q=tea%20%26%20coffee');
    expect(calls[0].url).toContain('type=expense&type=refund');
    expect(calls[0].url).not.toContain('merchant');
    expect(calls[0].url).not.toContain('tag=');
  });

  it('parses the error envelope into ApiError', async () => {
    handler = () => json(422, { error: { code: 'validation_failed', message: 'Bad', details: { amount: ['Too many decimals'] } } });
    const e = (await api.get('/x').catch((x: unknown) => x)) as ApiError;
    expect(e).toBeInstanceOf(ApiError);
    expect(e).toMatchObject({ status: 422, code: 'validation_failed', network: false });
    expect(e.fieldErrors()).toEqual({ amount: ['Too many decimals'] });
    expect(e.retryable).toBe(false);
  });

  it('a network failure is an ApiError flagged network/retryable (never a success)', async () => {
    handler = () => { throw new TypeError('Network request failed'); };
    const e = (await api.post('/transactions', {}).catch((x: unknown) => x)) as ApiError;
    expect(e).toMatchObject({ network: true, code: 'network_error', status: 0 });
    expect(e.retryable).toBe(true);
  });

  it('refreshes once on session_expired, stores rotated tokens and retries', async () => {
    handler = (c) => {
      if (c.url.endsWith('/auth/refresh')) return json(200, tokens(2));
      return headers(c).Authorization === 'Bearer at_2' ? json(200, { ok: 1 }) : err(401, 'session_expired');
    };
    await expect(api.get('/users/me')).resolves.toEqual({ ok: 1 });
    expect(calls.map((c) => c.url.replace(/.*\/api\/v1/, ''))).toEqual(['/users/me', '/auth/refresh', '/users/me']);
    expect((await loadTokens())?.refresh_token).toBe('rt_2');
  });

  it('concurrent 401s share ONE refresh (rotation-safe)', async () => {
    handler = async (c) => {
      if (c.url.endsWith('/auth/refresh')) {
        await new Promise((r) => setTimeout(r, 5));
        return json(200, tokens(2));
      }
      return headers(c).Authorization === 'Bearer at_2' ? json(200, { ok: 1 }) : err(401, 'session_expired');
    };
    await Promise.all([api.get('/a'), api.get('/b'), api.get('/c')]);
    expect(calls.filter((c) => c.url.endsWith('/auth/refresh'))).toHaveLength(1);
  });

  it('a rejected refresh clears tokens and reports auth lost', async () => {
    const lost = jest.fn();
    onAuthLost(lost);
    handler = (c) => (c.url.endsWith('/auth/refresh') ? err(401, 'refresh_reused') : err(401, 'session_expired'));
    const e = await api.get('/users/me').catch((x: ApiError) => x);
    expect(e).toMatchObject({ status: 401 });
    expect(lost).toHaveBeenCalledWith('refresh_reused');
    expect(await loadTokens()).toBeNull();
  });

  it('does not refresh on other 401 codes such as a wrong password', async () => {
    handler = () => err(401, 'invalid_credentials');
    await expect(request('POST', '/auth/reauthenticate', { body: { password: 'x' } })).rejects.toMatchObject({ code: 'invalid_credentials' });
    expect(calls).toHaveLength(1);
  });

  it('refuses authenticated calls without a session (no request sent)', async () => {
    _resetTokenCache();
    const SecureStore = jest.requireMock('expo-secure-store') as { __store: Map<string, string> };
    SecureStore.__store.clear();
    await expect(api.get('/users/me')).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(calls).toHaveLength(0);
  });
});
