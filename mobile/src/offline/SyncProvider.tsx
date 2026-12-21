import NetInfo from '@react-native-community/netinfo';
import { useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { ApiError } from '../api/client';
import { transactions } from '../api/endpoints';
import type { RefundInput, TransactionInput, TransferInput, WriteResult } from '../api/types';
import { sqliteDraftStore } from './sqliteDraftStore';
import { type Draft, type DraftKind, type DraftStore, editDraft, newDraft, recoverInterrupted, syncAll, type SyncReport } from './syncEngine';

export type SubmitOutcome =
  | { status: 'saved'; result: WriteResult }
  | { status: 'queued'; draft: Draft };

type Ctx = {
  drafts: Draft[];
  online: boolean;
  syncing: boolean;
  lastReport: SyncReport | null;
  submitOrQueue: (kind: DraftKind, payload: Record<string, unknown>) => Promise<SubmitOutcome>;
  syncNow: () => Promise<void>;
  discard: (localId: string) => Promise<void>;
  updateDraft: (localId: string, payload: Record<string, unknown>) => Promise<void>;
};

const SyncContext = createContext<Ctx | null>(null);

export function submitDraft(kind: DraftKind, payload: Record<string, unknown>, key: string): Promise<WriteResult> {
  switch (kind) {
    case 'transfer':
      return transactions.createTransfer(payload as unknown as TransferInput, key);
    case 'refund':
      return transactions.createRefund(payload as unknown as RefundInput, key);
    default:
      return transactions.create(payload as unknown as TransactionInput, key);
  }
}

export function SyncProvider({ children, store = sqliteDraftStore, enabled }: { children: React.ReactNode; store?: DraftStore; enabled: boolean }) {
  const qc = useQueryClient();
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [lastReport, setLastReport] = useState<SyncReport | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const refresh = useCallback(async () => setDrafts(await store.list()), [store]);

  const syncNow = useCallback(async () => {
    if (!enabledRef.current) return;
    setSyncing(true);
    try {
      const report = await syncAll(store, async (d) => {
        const res = await submitDraft(d.kind, d.payload, d.idempotency_key);
        return { serverId: res.transaction.id };
      });
      setLastReport(report);
      if (report.synced) await qc.invalidateQueries();
    } finally {
      setSyncing(false);
      await refresh();
    }
  }, [store, qc, refresh]);

  useEffect(() => {
    if (!enabled) return;
    recoverInterrupted(store).then(refresh).then(syncNow);
    const unsubNet = NetInfo.addEventListener((s) => {
      const isOnline = !!s.isConnected && s.isInternetReachable !== false;
      setOnline(isOnline);
      if (isOnline) void syncNow();
    });
    const sub = AppState.addEventListener('change', (st) => {
      if (st === 'active') void syncNow();
    });
    return () => {
      unsubNet();
      sub.remove();
    };
  }, [enabled, store, refresh, syncNow]);

  const submitOrQueue = useCallback(async (kind: DraftKind, payload: Record<string, unknown>): Promise<SubmitOutcome> => {
    const key = Crypto.randomUUID();
    try {
      const result = await submitDraft(kind, payload, key);
      return { status: 'saved', result };
    } catch (e) {
      if (e instanceof ApiError && e.network) {
        // We can't know whether the server committed it. Keep the SAME key so a retry replays, never duplicates.
        const draft = newDraft(kind, payload, { localId: Crypto.randomUUID(), key });
        await store.put(draft);
        await refresh();
        return { status: 'queued', draft };
      }
      throw e;
    }
  }, [store, refresh]);

  const discard = useCallback(async (localId: string) => {
    await store.remove(localId);
    await refresh();
  }, [store, refresh]);

  const updateDraft = useCallback(async (localId: string, payload: Record<string, unknown>) => {
    const d = await store.get(localId);
    if (!d) return;
    await store.put(editDraft(d, payload, Crypto.randomUUID()));
    await refresh();
  }, [store, refresh]);

  const value = useMemo(() => ({ drafts, online, syncing, lastReport, submitOrQueue, syncNow, discard, updateDraft }),
    [drafts, online, syncing, lastReport, submitOrQueue, syncNow, discard, updateDraft]);
  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync(): Ctx {
  const c = useContext(SyncContext);
  if (!c) throw new Error('useSync outside SyncProvider');
  return c;
}
