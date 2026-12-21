import * as SQLite from 'expo-sqlite';
import type { Draft, DraftStore } from './syncEngine';

/**
 * Drafts persist in the app's private SQLite database (sandboxed per app by iOS/Android). They hold
 * only the transaction the user typed — never credentials (those are in SecureStore).
 */
let dbPromise: Promise<SQLite.SQLiteDatabase> | null = null;

function db(): Promise<SQLite.SQLiteDatabase> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const d = await SQLite.openDatabaseAsync('drafts.db');
      await d.execAsync(`CREATE TABLE IF NOT EXISTS drafts (
        local_id TEXT PRIMARY KEY NOT NULL,
        idempotency_key TEXT NOT NULL,
        kind TEXT NOT NULL,
        payload TEXT NOT NULL,
        state TEXT NOT NULL,
        error_code TEXT,
        error_message TEXT,
        server_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );`);
      return d;
    })();
  }
  return dbPromise;
}

type Row = Omit<Draft, 'payload'> & { payload: string };
const fromRow = (r: Row): Draft => ({ ...r, payload: JSON.parse(r.payload) });

export const sqliteDraftStore: DraftStore = {
  async list() {
    const rows = await (await db()).getAllAsync<Row>('SELECT * FROM drafts ORDER BY created_at ASC');
    return rows.map(fromRow);
  },
  async get(localId) {
    const r = await (await db()).getFirstAsync<Row>('SELECT * FROM drafts WHERE local_id = ?', [localId]);
    return r ? fromRow(r) : null;
  },
  async put(d) {
    await (await db()).runAsync(
      `INSERT OR REPLACE INTO drafts (local_id, idempotency_key, kind, payload, state, error_code, error_message,
        server_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [d.local_id, d.idempotency_key, d.kind, JSON.stringify(d.payload), d.state, d.error_code, d.error_message,
        d.server_id, d.created_at, d.updated_at],
    );
  },
  async remove(localId) {
    await (await db()).runAsync('DELETE FROM drafts WHERE local_id = ?', [localId]);
  },
};

/** Remove every draft (used on sign-out so another account never sees them). */
export async function clearAllDrafts(): Promise<void> {
  await (await db()).runAsync('DELETE FROM drafts');
}
