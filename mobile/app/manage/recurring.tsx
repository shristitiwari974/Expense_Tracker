import { useQueryClient } from '@tanstack/react-query';
import * as Crypto from 'expo-crypto';
import React, { useState } from 'react';
import { View } from 'react-native';
import { recurring } from '../../src/api/endpoints';
import type { Recurring } from '../../src/api/types';
import { qk, useAccounts, useCategories, useDisplayPrefs, useRecurring } from '../../src/data';
import { errorMessage, formatDate, todayIn } from '../../src/format';
import { checkAmount, formatMinor } from '../../src/money';
import { AmountInput, Banner, Button, Chip, ConfirmSheet, Divider, EmptyState, ErrorState, Field, Loading, Picker, Row, Screen, Segmented, Sheet, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

type Freq = Recurring['frequency'];
const FREQ_LABEL: Record<Freq, string> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };

export function describeSchedule(r: Pick<Recurring, 'frequency' | 'interval'>): string {
  return r.interval === 1 ? `Every ${FREQ_LABEL[r.frequency]}` : `Every ${r.interval} ${FREQ_LABEL[r.frequency]}s`;
}

export default function RecurringScreen() {
  const qc = useQueryClient();
  const { currency, format, dateFormat, timezone } = useDisplayPrefs();
  const list = useRecurring();
  const accs = useAccounts();
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ type: 'expense' as 'expense' | 'income', amount: '', title: '', frequency: 'monthly' as Freq, interval: '1',
    start: todayIn(timezone), end: '', categoryId: null as string | null, accountId: null as string | null });
  const cats = useCategories(form.type);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRecord, setConfirmRecord] = useState<Recurring | null>(null);
  const refresh = () => qc.invalidateQueries();

  async function create() {
    const amt = checkAmount(form.amount, currency);
    if (!amt.ok) return setErr(amt.error);
    if (!form.title.trim()) return setErr('Give it a title, e.g. Rent.');
    const interval = Number(form.interval);
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) return setErr('Repeat interval must be 1–365.');
    setBusy(true);
    setErr(null);
    try {
      await recurring.create({ type: form.type, amount: amt.normalized, currency, title: form.title.trim(), frequency: form.frequency,
        interval, start_date: form.start, end_date: form.end || undefined, category_id: form.categoryId ?? undefined,
        account_id: form.accountId ?? undefined }, Crypto.randomUUID());
      await refresh();
      setCreating(false);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
      setConfirmRecord(null);
    }
  }

  if (list.isLoading) return <Loading />;
  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;

  return (
    <Screen>
      <Text muted style={{ marginBottom: space.md }}>
        Recurring rules are reminders, not payments. An entry is added to your ledger only when you tap “Record”.
      </Text>
      {err && !creating ? <Banner text={err} tone="danger" /> : null}
      {list.data?.length ? list.data.map((r) => (
        <View key={r.id} style={{ marginBottom: space.md }}>
          <Row title={r.title ?? 'Recurring'} subtitle={`${describeSchedule(r)}${r.next_occurrence_date ? ` · next ${formatDate(r.next_occurrence_date, dateFormat)}` : ' · ended'}`}
            right={<Text style={{ fontVariant: ['tabular-nums'] }}>{formatMinor(r.amount_minor, r.currency, format)}</Text>} />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
            {r.is_due ? <Chip label="Due" tone="warning" /> : null}
            {!r.is_active ? <Chip label="Paused" /> : null}
            {r.is_due && r.is_active ? <Button title="Record" kind="secondary" onPress={() => setConfirmRecord(r)} style={{ marginRight: space.sm }} /> : null}
            {r.is_due && r.is_active ? <Button title="Skip" kind="ghost" onPress={() => act(() => recurring.skip(r.id))} /> : null}
            <Button title={r.is_active ? 'Pause' : 'Resume'} kind="ghost"
              onPress={() => act(() => (r.is_active ? recurring.deactivate(r.id) : recurring.activate(r.id)))} />
          </View>
          <Divider />
        </View>
      )) : <EmptyState title="No recurring entries" message="Add rent, salary or subscriptions so you never forget to record them." />}
      <Button title="Add recurring" onPress={() => { setErr(null); setCreating(true); }} style={{ marginTop: space.lg }} />

      <ConfirmSheet visible={!!confirmRecord} title="Record this occurrence?" confirmLabel="Record" loading={busy}
        onCancel={() => setConfirmRecord(null)} onConfirm={() => confirmRecord && act(() => recurring.record(confirmRecord.id))}
        message={confirmRecord ? `Adds ${formatMinor(confirmRecord.amount_minor, confirmRecord.currency, format)} “${confirmRecord.title}” dated ${confirmRecord.next_occurrence_date ? formatDate(confirmRecord.next_occurrence_date, dateFormat) : ''} to your ledger. Recording the same date twice is impossible.` : ''} />

      <Sheet visible={creating} onClose={() => setCreating(false)} title="New recurring entry">
        {err ? <Banner text={err} tone="danger" /> : null}
        <Segmented options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} value={form.type}
          onChange={(t) => setForm({ ...form, type: t, categoryId: null })} />
        <AmountInput value={form.amount} onChangeText={(s) => setForm({ ...form, amount: s })} currency={currency} />
        <Field label="Title" value={form.title} onChangeText={(s) => setForm({ ...form, title: s })} placeholder="e.g. Rent" maxLength={120} />
        <Picker label="Category" value={form.categoryId} allowNone placeholder="None"
          options={(cats.data ?? []).filter((c) => !c.is_archived).map((c) => ({ value: c.id, label: c.name }))} onChange={(v) => setForm({ ...form, categoryId: v })} />
        <Picker label="Account" value={form.accountId} allowNone placeholder="None"
          options={(accs.data ?? []).filter((a) => a.is_active).map((a) => ({ value: a.id, label: a.name }))} onChange={(v) => setForm({ ...form, accountId: v })} />
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <View style={{ width: 90 }}><Field label="Every" value={form.interval} onChangeText={(s) => setForm({ ...form, interval: s.replace(/\D/g, '') })} keyboardType="number-pad" /></View>
          <View style={{ flex: 1 }}>
            <Picker label="Unit" value={form.frequency} onChange={(v) => v && setForm({ ...form, frequency: v })}
              options={(Object.keys(FREQ_LABEL) as Freq[]).map((f) => ({ value: f, label: `${FREQ_LABEL[f]}(s)` }))} />
          </View>
        </View>
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <View style={{ flex: 1 }}><Field label="Starts" value={form.start} onChangeText={(s) => setForm({ ...form, start: s })} placeholder="YYYY-MM-DD" /></View>
          <View style={{ flex: 1 }}><Field label="Ends (optional)" value={form.end} onChangeText={(s) => setForm({ ...form, end: s })} placeholder="YYYY-MM-DD" /></View>
        </View>
        <Button title="Save rule" onPress={create} loading={busy} />
      </Sheet>
    </Screen>
  );
}
