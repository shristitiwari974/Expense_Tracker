import { act, render } from '@testing-library/react-native';
import React from 'react';
import { ApiError } from '../src/api/client';
import type { Draft, DraftStore } from '../src/offline/syncEngine';
import { _resetSyncState } from '../src/offline/syncEngine';
import { SyncProvider, useSync } from '../src/offline/SyncProvider';
import { txn, withQuery } from './fixtures';

const mockCreate = jest.fn();
const mockTransfer = jest.fn();
jest.mock('../src/api/endpoints', () => ({
  transactions: {
    create: (...a: unknown[]) => mockCreate(...a),
    createTransfer: (...a: unknown[]) => mockTransfer(...a),
    createRefund: jest.fn(),
  },
}));
jest.mock('../src/offline/sqliteDraftStore', () => ({ sqliteDraftStore: {}, clearAllDrafts: jest.fn() }));

function memoryStore(): DraftStore & { rows: Map<string, Draft> } {
  const rows = new Map<string, Draft>();
  return {
    rows,
    list: async () => [...rows.values()],
    get: async (id) => rows.get(id) ?? null,
    put: async (d) => { rows.set(d.local_id, { ...d }); },
    remove: async (id) => { rows.delete(id); },
  };
}

async function mount(store: DraftStore, enabled = false) {
  let ctx!: ReturnType<typeof useSync>;
  function Probe() {
    ctx = useSync();
    return null;
  }
  await render(withQuery(<SyncProvider store={store} enabled={enabled}><Probe /></SyncProvider>));
  return () => ctx;
}

beforeEach(() => {
  jest.clearAllMocks();
  _resetSyncState();
});

describe('submitOrQueue', () => {
  it('online: saves directly with an idempotency key; nothing queued', async () => {
    const store = memoryStore();
    mockCreate.mockResolvedValue({ transaction: txn(), idempotent_replay: false, possible_duplicates: [] });
    const get = await mount(store);
    let out: Awaited<ReturnType<ReturnType<typeof useSync>['submitOrQueue']>> | undefined;
    await act(async () => { out = await get().submitOrQueue('transaction', { type: 'expense', amount: '5.00' }); });
    expect(out?.status).toBe('saved');
    expect(mockCreate.mock.calls[0][1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.rows.size).toBe(0);
  });

  it('network failure: queues a draft that reuses the SAME key (the server may already have it)', async () => {
    const store = memoryStore();
    mockTransfer.mockRejectedValue(new ApiError({ status: 0, code: 'timeout', message: 'slow', network: true }));
    const get = await mount(store);
    let out: Awaited<ReturnType<ReturnType<typeof useSync>['submitOrQueue']>> | undefined;
    await act(async () => { out = await get().submitOrQueue('transfer', { amount: '5.00', from_account_id: 'a1', to_account_id: 'a2' }); });
    expect(out?.status).toBe('queued');
    const [draft] = [...store.rows.values()];
    expect(draft.idempotency_key).toBe(mockTransfer.mock.calls[0][1]);
    expect(draft).toMatchObject({ kind: 'transfer', state: 'local', payload: { source: 'offline_draft' } });
    expect(get().drafts).toHaveLength(1);
  });

  it('server rejection: throws to the form and stores nothing', async () => {
    const store = memoryStore();
    mockCreate.mockRejectedValue(new ApiError({ status: 422, code: 'validation_failed', message: 'bad' }));
    const get = await mount(store);
    await act(async () => {
      await expect(get().submitOrQueue('transaction', { type: 'expense', amount: '5.00' })).rejects.toMatchObject({ status: 422 });
    });
    expect(store.rows.size).toBe(0);
  });
});
