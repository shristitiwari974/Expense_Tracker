import { ApiError } from '../src/api/client';
import { _resetSyncState, type Draft, type DraftStore, editDraft, newDraft, recoverInterrupted, syncAll } from '../src/offline/syncEngine';

function memoryStore(initial: Draft[] = []): DraftStore & { rows: Map<string, Draft> } {
  const rows = new Map(initial.map((d) => [d.local_id, d]));
  return {
    rows,
    list: async () => [...rows.values()],
    get: async (id) => rows.get(id) ?? null,
    put: async (d) => { rows.set(d.local_id, { ...d }); },
    remove: async (id) => { rows.delete(id); },
  };
}

const draft = (n: number, over: Partial<Draft> = {}): Draft => ({
  ...newDraft('transaction', { type: 'expense', amount: `${n}.00` }, { localId: `L${n}`, key: `K${n}` }),
  created_at: `2026-12-20T10:00:0${n}.000Z`,
  ...over,
});

const network = () => new ApiError({ status: 0, code: 'network_error', message: 'offline', network: true });
const http = (status: number, code: string) => new ApiError({ status, code, message: code });

beforeEach(() => _resetSyncState());

describe('offline draft sync', () => {
  it('a new draft is local, never committed, and marked as an offline draft', () => {
    const d = draft(1);
    expect(d.state).toBe('local');
    expect(d.server_id).toBeNull();
    expect(d.payload.source).toBe('offline_draft');
  });

  it('marks synced ONLY after the server confirms, recording the ledger id', async () => {
    const store = memoryStore([draft(1)]);
    const submit = jest.fn(async () => ({ serverId: 'srv-1' }));
    const r = await syncAll(store, submit);
    expect(r).toEqual({ synced: 1, failed: 0, pending: 0, stoppedForAuth: false });
    expect(store.rows.get('L1')).toMatchObject({ state: 'synced', server_id: 'srv-1' });
  });

  it('network failure keeps the draft local with the SAME idempotency key for retry', async () => {
    const store = memoryStore([draft(1)]);
    const keys: string[] = [];
    const submit = jest.fn(async (d: Draft): Promise<{ serverId: string }> => { keys.push(d.idempotency_key); throw network(); });
    await syncAll(store, submit);
    expect(store.rows.get('L1')).toMatchObject({ state: 'local', idempotency_key: 'K1', server_id: null });
    submit.mockImplementation(async (d: Draft) => { keys.push(d.idempotency_key); return { serverId: 'srv' }; });
    await syncAll(store, submit);
    expect(keys).toEqual(['K1', 'K1']);
    expect(store.rows.get('L1')!.state).toBe('synced');
  });

  it.each([[500, 'internal'], [503, 'unavailable'], [429, 'rate_limited']])('HTTP %d is retryable, not failed', async (status, code) => {
    const store = memoryStore([draft(1)]);
    await syncAll(store, async () => { throw http(status, code); });
    expect(store.rows.get('L1')!.state).toBe('local');
  });

  it.each([[422, 'validation_failed'], [409, 'conflict'], [404, 'not_found']])('HTTP %d marks the draft failed and preserves it', async (status, code) => {
    const store = memoryStore([draft(1)]);
    const r = await syncAll(store, async () => { throw http(status, code); });
    expect(r.failed).toBe(1);
    expect(store.rows.get('L1')).toMatchObject({ state: 'failed', error_code: code, payload: expect.objectContaining({ amount: '1.00' }) });
    // a failed draft is not resubmitted automatically
    const submit = jest.fn();
    await syncAll(store, submit);
    expect(submit).not.toHaveBeenCalled();
  });

  it('401 stops the run; remaining drafts stay local', async () => {
    const store = memoryStore([draft(1), draft(2)]);
    const submit = jest.fn(async () => { throw http(401, 'session_expired'); });
    const r = await syncAll(store, submit);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ stoppedForAuth: true, pending: 2 });
    expect(store.rows.get('L2')!.state).toBe('local');
  });

  it('submits oldest first and continues past a single failure', async () => {
    const store = memoryStore([draft(3), draft(1), draft(2)]);
    const order: string[] = [];
    await syncAll(store, async (d) => {
      order.push(d.local_id);
      if (d.local_id === 'L2') throw http(422, 'validation_failed');
      return { serverId: `s-${d.local_id}` };
    });
    expect(order).toEqual(['L1', 'L2', 'L3']);
    expect(store.rows.get('L3')!.state).toBe('synced');
  });

  it('concurrent triggers share one run — no double submission', async () => {
    const store = memoryStore([draft(1)]);
    let resolve!: (v: { serverId: string }) => void;
    const submit = jest.fn(() => new Promise<{ serverId: string }>((r) => { resolve = r; }));
    const a = syncAll(store, submit);
    const b = syncAll(store, submit);
    await new Promise((r) => setTimeout(r, 0));
    resolve({ serverId: 's' });
    await Promise.all([a, b]);
    expect(submit).toHaveBeenCalledTimes(1);
  });

  it('a draft interrupted mid-request (app killed) is resent with its original key', async () => {
    const store = memoryStore([draft(1, { state: 'syncing' })]);
    await recoverInterrupted(store);
    expect(store.rows.get('L1')!.state).toBe('local');
    const submit = jest.fn(async () => ({ serverId: 's' }));
    await syncAll(store, submit);
    expect((submit.mock.calls[0] as unknown as [Draft])[0].idempotency_key).toBe('K1');
  });

  it('editing a draft issues a new key and resets it to local', () => {
    const d = editDraft(draft(1, { state: 'failed', error_code: 'x' }), { type: 'expense', amount: '2.00' }, 'K-new');
    expect(d).toMatchObject({ state: 'local', idempotency_key: 'K-new', error_code: null, payload: { amount: '2.00', source: 'offline_draft' } });
  });

  it('prunes synced drafts after 24 hours', async () => {
    const old = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
    const store = memoryStore([draft(1, { state: 'synced', server_id: 's', updated_at: old })]);
    await syncAll(store, jest.fn());
    expect(store.rows.size).toBe(0);
  });
});
