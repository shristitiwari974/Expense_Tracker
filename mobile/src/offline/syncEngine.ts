/**
 * Offline draft synchronisation — pure logic (storage and network are injected, so it is unit-tested).
 *
 * Invariants
 * - A draft is NEVER a committed transaction. It becomes "synced" only after the server answered 2xx
 *   (201 created or 200 idempotent replay) and returned the ledger id.
 * - Each draft keeps ONE idempotency key for its whole life. If a request times out after the server
 *   committed, the retry replays the original record instead of creating a duplicate.
 * - Network errors / 5xx / 429 → back to "local" (retry later, same key). Validation/conflict errors →
 *   "failed", preserved for the user to review, edit (new key) or discard. 401 → stop; sign-in needed.
 * - Only one sync run at a time (mutex), so a double trigger can't double-submit.
 */
import { ApiError } from '../api/client';

export type DraftKind = 'transaction' | 'transfer' | 'refund';
export type DraftState = 'local' | 'syncing' | 'synced' | 'failed';

export interface Draft {
  local_id: string;
  idempotency_key: string;
  kind: DraftKind;
  payload: Record<string, unknown>;
  state: DraftState;
  error_code: string | null;
  error_message: string | null;
  server_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface DraftStore {
  list(): Promise<Draft[]>;
  get(localId: string): Promise<Draft | null>;
  put(d: Draft): Promise<void>;
  remove(localId: string): Promise<void>;
}

export type Submitter = (d: Draft) => Promise<{ serverId: string }>;
export type SyncReport = { synced: number; failed: number; pending: number; stoppedForAuth: boolean };

const SYNCED_RETENTION_MS = 24 * 60 * 60 * 1000;
let running: Promise<SyncReport> | null = null;

const now = () => new Date().toISOString();

export function newDraft(kind: DraftKind, payload: Record<string, unknown>, ids: { localId: string; key: string }): Draft {
  const t = now();
  return { local_id: ids.localId, idempotency_key: ids.key, kind, payload: { ...payload, source: 'offline_draft' },
    state: 'local', error_code: null, error_message: null, server_id: null, created_at: t, updated_at: t };
}

/** After an app restart, a draft caught mid-request is safe to resend (same key → no duplicate). */
export async function recoverInterrupted(store: DraftStore): Promise<void> {
  for (const d of await store.list()) {
    if (d.state === 'syncing') await store.put({ ...d, state: 'local', updated_at: now() });
  }
}

export function syncAll(store: DraftStore, submit: Submitter): Promise<SyncReport> {
  if (running) return running; // a second trigger joins the run in progress
  running = (async () => {
    const report: SyncReport = { synced: 0, failed: 0, pending: 0, stoppedForAuth: false };
    const drafts = (await store.list()).sort((a, b) => a.created_at.localeCompare(b.created_at));
    for (const d of drafts) {
      if (d.state === 'synced') {
        if (Date.now() - Date.parse(d.updated_at) > SYNCED_RETENTION_MS) await store.remove(d.local_id);
        continue;
      }
      if (d.state === 'failed') continue; // needs the user's review
      if (report.stoppedForAuth) {
        report.pending++;
        continue;
      }
      await store.put({ ...d, state: 'syncing', updated_at: now() });
      try {
        const { serverId } = await submit(d);
        await store.put({ ...d, state: 'synced', server_id: serverId, error_code: null, error_message: null, updated_at: now() });
        report.synced++;
      } catch (e) {
        const err = e instanceof ApiError ? e : new ApiError({ status: 0, code: 'unknown', message: String(e), network: true });
        if (err.status === 401) {
          report.stoppedForAuth = true;
          report.pending++;
          await store.put({ ...d, state: 'local', error_code: err.code, error_message: 'Sign in again to sync.', updated_at: now() });
        } else if (err.retryable) {
          report.pending++;
          await store.put({ ...d, state: 'local', error_code: err.code, error_message: 'Will retry when online.', updated_at: now() });
        } else {
          report.failed++;
          await store.put({ ...d, state: 'failed', error_code: err.code, error_message: err.message, updated_at: now() });
        }
      }
    }
    return report;
  })().finally(() => {
    running = null;
  });
  return running;
}

/** Editing a draft changes the request, so it gets a fresh key (the old one was never committed, or was rejected). */
export function editDraft(d: Draft, payload: Record<string, unknown>, newKey: string): Draft {
  return { ...d, payload: { ...payload, source: 'offline_draft' }, idempotency_key: newKey, state: 'local',
    error_code: null, error_message: null, updated_at: now() };
}

export function _resetSyncState(): void {
  running = null;
}
