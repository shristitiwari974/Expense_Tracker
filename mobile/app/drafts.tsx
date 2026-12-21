import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { View } from 'react-native';
import { useDisplayPrefs } from '../src/data';
import { buildPayload, clean, DRAFT_STATE_LABEL, type EntryForm, formFromPayload } from '../src/forms';
import { checkAmount, formatMinor } from '../src/money';
import type { Draft } from '../src/offline/syncEngine';
import { useSync } from '../src/offline/SyncProvider';
import { EntryFormView } from '../src/screens/EntryFormView';
import { Banner, Button, Chip, ConfirmSheet, Divider, EmptyState, Row, Screen, Sheet, Text } from '../src/ui/components';
import { space } from '../src/ui/theme';

function draftAmount(d: Draft, format: 'indian' | 'international'): string {
  const cur = String(d.payload.currency ?? 'INR');
  const r = checkAmount(String(d.payload.amount ?? ''), cur);
  return r.ok ? formatMinor(r.minor, cur, format) : String(d.payload.amount ?? '');
}

function draftTitle(d: Draft): string {
  const p = d.payload as Record<string, string>;
  return p.title || p.merchant || (d.kind === 'transfer' ? 'Transfer' : d.kind === 'refund' ? 'Refund' : p.type === 'income' ? 'Income' : 'Expense');
}

export default function Drafts() {
  const { justQueued } = useLocalSearchParams<{ justQueued?: string }>();
  const { drafts, online, syncing, syncNow, discard, updateDraft, lastReport } = useSync();
  const { format } = useDisplayPrefs();
  const [editing, setEditing] = useState<{ d: Draft; form: EntryForm } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [toDiscard, setToDiscard] = useState<Draft | null>(null);

  const visible = drafts.filter((d) => d.state !== 'synced' || justQueued);
  const unsynced = drafts.filter((d) => d.state !== 'synced');

  async function saveEdit() {
    if (!editing) return;
    const built = buildPayload(editing.form);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    await updateDraft(editing.d.local_id, clean(built.payload));
    setEditing(null);
    void syncNow();
  }

  return (
    <Screen>
      {justQueued ? (
        <Banner tone="warning" text="No connection — your entry is saved on this device only. It is NOT in your ledger yet and will sync automatically when you're back online." />
      ) : null}
      {!online ? <Banner tone="info" text="You're offline. Drafts sync automatically when the connection returns." /> : null}
      {lastReport?.stoppedForAuth ? <Banner tone="danger" text="Sign in again to sync your drafts." /> : null}

      {visible.length ? visible.map((d) => (
        <View key={d.local_id}>
          <Row title={draftTitle(d)} subtitle={`${d.kind === 'transaction' ? String(d.payload.type) : d.kind} · ${new Date(d.created_at).toLocaleString()}`}
            right={<Text style={{ fontVariant: ['tabular-nums'] }}>{draftAmount(d, format)}</Text>}
            onPress={d.state === 'synced' && d.server_id ? () => router.replace(`/transaction/${d.server_id}`) : undefined} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
            <Chip label={DRAFT_STATE_LABEL[d.state]} tone={d.state === 'failed' ? 'danger' : d.state === 'synced' ? 'success' : 'warning'} />
          </View>
          {d.error_message && d.state !== 'synced' ? <Text v="small" muted>{d.error_message}</Text> : null}
          {d.state === 'failed' || d.state === 'local' ? (
            <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.sm }}>
              {d.state === 'failed' ? (
                // Only rejected drafts are editable: a "local" draft may already be committed (e.g. a timeout after the
                // server saved it). Editing would need a new idempotency key and could create a duplicate.
                <Button title="Edit" kind="secondary" style={{ flex: 1 }}
                  onPress={() => { setErrors({}); setEditing({ d, form: formFromPayload(d.kind, d.payload) }); }} />
              ) : null}
              <Button title="Discard" kind="ghost" style={{ flex: 1 }} onPress={() => setToDiscard(d)} />
            </View>
          ) : null}
          <Divider />
        </View>
      )) : <EmptyState title="No drafts" message="Entries made without a connection appear here until they reach your ledger." />}

      {unsynced.length ? <Button title="Sync now" onPress={() => void syncNow()} loading={syncing} disabled={!online} style={{ marginTop: space.lg }} /> : null}

      <Sheet visible={!!editing} onClose={() => setEditing(null)} title="Edit draft">
        {editing ? (
          <EntryFormView form={editing.form} setForm={(f) => setEditing({ ...editing, form: f })} errors={errors}
            onSubmit={saveEdit} submitting={false} submitLabel="Save draft and sync" lockKind />
        ) : null}
      </Sheet>

      <ConfirmSheet visible={!!toDiscard} title="Discard this draft?" confirmLabel="Discard" danger onCancel={() => setToDiscard(null)}
        message={toDiscard?.state === 'failed' ? 'The server rejected it, so it is not in your ledger. Discarding removes it from this device permanently.'
          : 'If the connection dropped after the server received it, it may already be in your ledger — check Activity. Discarding removes only this device copy.'}
        onConfirm={async () => { if (toDiscard) await discard(toDiscard.local_id); setToDiscard(null); }}>
        {toDiscard ? <Row title={draftTitle(toDiscard)} right={<Text>{draftAmount(toDiscard, format)}</Text>} /> : null}
      </ConfirmSheet>
    </Screen>
  );
}
