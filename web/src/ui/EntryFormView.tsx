import { useMemo, useState, type FormEvent } from 'react';
import { useAccounts, useCategories, usePaymentMethods } from '../data';
import type { EntryForm, EntryKind } from '../forms';
import { CURRENCIES } from '../money';
import { Button, Chip, Field, Segmented, Select } from './components';

const KIND_OPTIONS: { value: EntryKind; label: string }[] = [
  { value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' },
  { value: 'transfer', label: 'Transfer' }, { value: 'refund', label: 'Refund' },
];

/** One form for all four entry types. Only the amount is required for an expense, income or refund. */
export function EntryFormView({ form, setForm, errors, onSubmit, submitting, submitLabel, lockKind, refundContext, allowedKinds }:
  { form: EntryForm; setForm: (f: EntryForm) => void; errors: Record<string, string>; onSubmit: () => void;
    submitting: boolean; submitLabel: string; lockKind?: boolean; refundContext?: string | null; allowedKinds?: EntryKind[] }) {
  const [more, setMore] = useState(false);
  const cats = useCategories(form.kind === 'income' ? 'income' : 'expense');
  const accs = useAccounts();
  const pms = usePaymentMethods();
  const set = <K extends keyof EntryForm>(k: K, v: EntryForm[K]) => setForm({ ...form, [k]: v });

  const accountOptions = useMemo(() => (accs.data ?? []).filter((a) => a.is_active)
    .map((a) => ({ value: a.id, label: `${a.name} (${a.currency})` })), [accs.data]);
  const topCats = (cats.data ?? []).filter((x) => !x.is_archived);

  function submit(e: FormEvent) {
    e.preventDefault();
    onSubmit();
  }

  return (
    <form onSubmit={submit} noValidate>
      {lockKind ? null : (
        <Segmented label="Entry type" options={KIND_OPTIONS.filter((o) => !allowedKinds || allowedKinds.includes(o.value))} value={form.kind}
          onChange={(k) => setForm({ ...form, kind: k, categoryId: null, toAccountId: k === 'transfer' ? form.toAccountId : null })} />
      )}
      {refundContext ? <p className="small muted">{refundContext}</p> : null}

      <Field label={`Amount (${form.currency})`} value={form.amount} onChange={(s) => set('amount', s)} inputMode="decimal"
        placeholder="0.00" error={errors.amount} autoFocus className="amount-input" />

      {form.kind === 'transfer' ? (
        <>
          <Select label="From account" value={form.accountId} options={accountOptions} onChange={(v) => set('accountId', v)}
            placeholder="Choose account" error={errors.accountId} />
          <Select label="To account" value={form.toAccountId} options={accountOptions} onChange={(v) => set('toAccountId', v)}
            placeholder="Choose account" error={errors.toAccountId} />
          <p className="small muted">A transfer moves your own money. It is never counted as spending or income.</p>
        </>
      ) : null}

      {form.kind === 'expense' || form.kind === 'income' ? (
        <>
          <div className="label" style={{ marginBottom: 6, textTransform: 'none' }}>Category</div>
          <div className="chips">
            {topCats.map((cat) => (
              <Chip key={cat.id} label={cat.name} selected={form.categoryId === cat.id}
                onClick={() => set('categoryId', form.categoryId === cat.id ? null : cat.id)} />
            ))}
          </div>
        </>
      ) : null}

      <Field label={form.kind === 'transfer' ? 'Note title (optional)' : 'Title'} value={form.title} onChange={(s) => set('title', s)}
        placeholder={form.kind === 'expense' ? 'e.g. Lunch' : form.kind === 'income' ? 'e.g. Salary' : ''} error={errors.title} maxLength={120} />

      {form.kind !== 'transfer' ? (
        <Select label="Account" value={form.accountId} options={accountOptions} onChange={(v) => set('accountId', v)} allowNone placeholder="No account" />
      ) : null}

      <Button kind="ghost" onClick={() => setMore(!more)} aria-expanded={more} style={{ padding: 0, marginBottom: 10 }}>
        {more ? 'Hide details' : 'More details'}
      </Button>

      {more ? (
        <>
          {form.kind !== 'transfer' ? (
            <>
              <Field label={form.kind === 'income' ? 'From (payer)' : 'Merchant'} value={form.merchant} onChange={(s) => set('merchant', s)} maxLength={120} />
              <Select label="Payment method" value={form.paymentMethodId}
                options={(pms.data ?? []).filter((p) => p.is_active).map((p) => ({ value: p.id, label: p.name }))}
                onChange={(v) => set('paymentMethodId', v)} allowNone placeholder="Not specified" />
            </>
          ) : null}
          <div className="grid-2">
            <Field label="Date" type="date" value={form.date} onChange={(s) => set('date', s)} error={errors.date} />
            <Field label="Time" type="time" value={form.time} onChange={(s) => set('time', s)} error={errors.time} />
          </div>
          <Select label="Currency" value={form.currency} options={CURRENCIES.map((x) => ({ value: x, label: x }))}
            onChange={(v) => v && set('currency', v)} />
          <Field label="Tags" value={form.tags} onChange={(s) => set('tags', s)} placeholder="comma separated, e.g. work, trip" />
          <Field label="Notes" value={form.notes} onChange={(s) => set('notes', s)} multiline maxLength={2000} />
        </>
      ) : null}

      <Button type="submit" block loading={submitting} style={{ marginTop: 8 }}>{submitLabel}</Button>
    </form>
  );
}
