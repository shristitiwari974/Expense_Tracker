import React, { useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import { useCategories, useAccounts, usePaymentMethods } from '../data';
import type { EntryForm, EntryKind } from '../forms';
import { CURRENCIES } from '../money';
import { AmountInput, Button, Chip, Field, Picker, Segmented, Text } from '../ui/components';
import { space, useColors } from '../ui/theme';

const KIND_OPTIONS: { value: EntryKind; label: string }[] = [
  { value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' },
  { value: 'transfer', label: 'Transfer' }, { value: 'refund', label: 'Refund' },
];

/**
 * One fast form for all four entry types. Only the amount is required for an expense/income/refund;
 * everything else is optional and tucked under "More details".
 */
export function EntryFormView({ form, setForm, errors, onSubmit, submitting, submitLabel, lockKind, refundContext, allowedKinds }:
  { form: EntryForm; setForm: (f: EntryForm) => void; errors: Record<string, string>; onSubmit: () => void;
    submitting: boolean; submitLabel: string; lockKind?: boolean; refundContext?: string | null; allowedKinds?: EntryKind[] }) {
  const c = useColors();
  const [more, setMore] = useState(false);
  const catKind = form.kind === 'income' ? 'income' : 'expense';
  const cats = useCategories(catKind);
  const accs = useAccounts();
  const pms = usePaymentMethods();
  const set = <K extends keyof EntryForm>(k: K, v: EntryForm[K]) => setForm({ ...form, [k]: v });

  const activeAccounts = useMemo(() => (accs.data ?? []).filter((a) => a.is_active), [accs.data]);
  const accountOptions = activeAccounts.map((a) => ({ value: a.id, label: a.name, hint: a.currency }));
  const topCats = (cats.data ?? []).filter((x) => !x.is_archived);

  return (
    <View>
      {lockKind ? null : (
        <Segmented options={KIND_OPTIONS.filter((o) => !allowedKinds || allowedKinds.includes(o.value))} value={form.kind}
          onChange={(k) => setForm({ ...form, kind: k, categoryId: null, toAccountId: k === 'transfer' ? form.toAccountId : null })} />
      )}
      {refundContext ? <Text v="small" muted style={{ marginTop: space.md }}>{refundContext}</Text> : null}

      <AmountInput value={form.amount} onChangeText={(s) => set('amount', s)} currency={form.currency} error={errors.amount} autoFocus />

      {form.kind === 'transfer' ? (
        <>
          <Picker label="From account" value={form.accountId} options={accountOptions} onChange={(v) => set('accountId', v)} placeholder="Choose account" />
          {errors.accountId ? <Text v="small" color={c.danger}>{errors.accountId}</Text> : null}
          <Picker label="To account" value={form.toAccountId} options={accountOptions} onChange={(v) => set('toAccountId', v)} placeholder="Choose account" />
          {errors.toAccountId ? <Text v="small" color={c.danger}>{errors.toAccountId}</Text> : null}
          <Text v="small" muted style={{ marginBottom: space.md }}>A transfer moves your own money. It is never counted as spending or income.</Text>
        </>
      ) : null}

      {form.kind === 'expense' || form.kind === 'income' ? (
        <>
          <Text v="label" muted style={{ marginBottom: space.sm }}>Category</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: space.md }}>
            {topCats.map((cat) => (
              <Chip key={cat.id} label={cat.name} selected={form.categoryId === cat.id}
                onPress={() => set('categoryId', form.categoryId === cat.id ? null : cat.id)} />
            ))}
          </View>
        </>
      ) : null}

      <Field label={form.kind === 'transfer' ? 'Note title (optional)' : 'Title'} value={form.title} onChangeText={(s) => set('title', s)}
        placeholder={form.kind === 'expense' ? 'e.g. Lunch' : form.kind === 'income' ? 'e.g. Salary' : ''} error={errors.title} maxLength={120} />

      {form.kind !== 'transfer' ? (
        <Picker label="Account" value={form.accountId} options={accountOptions} onChange={(v) => set('accountId', v)} allowNone placeholder="No account" />
      ) : null}

      <Pressable accessibilityRole="button" accessibilityState={{ expanded: more }} onPress={() => setMore(!more)} style={{ paddingVertical: space.md }}>
        <Text color={c.primary}>{more ? 'Hide details' : 'More details'}</Text>
      </Pressable>

      {more ? (
        <>
          {form.kind !== 'transfer' ? (
            <>
              <Field label={form.kind === 'income' ? 'From (payer)' : 'Merchant'} value={form.merchant} onChangeText={(s) => set('merchant', s)} maxLength={120} />
              <Picker label="Payment method" value={form.paymentMethodId}
                options={(pms.data ?? []).filter((p) => p.is_active).map((p) => ({ value: p.id, label: p.name }))}
                onChange={(v) => set('paymentMethodId', v)} allowNone placeholder="Not specified" />
            </>
          ) : null}
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <View style={{ flex: 1 }}><Field label="Date" value={form.date} onChangeText={(s) => set('date', s)} placeholder="YYYY-MM-DD" error={errors.date} /></View>
            <View style={{ width: 110 }}><Field label="Time" value={form.time} onChangeText={(s) => set('time', s)} placeholder="HH:MM" error={errors.time} /></View>
          </View>
          <Picker label="Currency" value={form.currency} options={CURRENCIES.map((x) => ({ value: x, label: x }))}
            onChange={(v) => v && set('currency', v)} />
          <Field label="Tags" value={form.tags} onChangeText={(s) => set('tags', s)} placeholder="comma separated, e.g. work, trip" />
          <Field label="Notes" value={form.notes} onChangeText={(s) => set('notes', s)} multiline maxLength={2000} style={{ minHeight: 80, paddingTop: space.sm }} />
        </>
      ) : null}

      <Button title={submitLabel} onPress={onSubmit} loading={submitting} style={{ marginTop: space.md }} />
    </View>
  );
}
