import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import { transactions } from '@/api/endpoints';
import type { Duplicate, RefundInput, Transaction, TransactionInput, TransferInput, WriteResult } from '@/api/types';
import { qk, useAccounts, useCategories, useDisplayPrefs, usePaymentMethods } from '@/data';
import { errorMessage, todayIn } from '@/format';
import { buildPayload, clean, diffPatch, type EntryForm, type EntryKind } from '@/forms';
import { CURRENCIES, formatMinor, minorToInput } from '@/money';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { FormField, Notice, ResponsiveSheet, Segments } from './overlay';
import { TransactionRow } from './transaction-row';
import { iconFor } from './primitives';

const pad = (n: number) => String(n).padStart(2, '0');
const nowTime = () => {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

export function formFromTransaction(t: Transaction): EntryForm {
  const d = new Date(t.occurred_at);
  return {
    kind: t.type, amount: minorToInput(t.amount_minor, t.currency), currency: t.currency, title: t.title ?? '',
    merchant: t.merchant ?? '', categoryId: t.category?.id ?? null, accountId: t.account?.id ?? null,
    toAccountId: t.counter_account?.id ?? null, paymentMethodId: t.payment_method?.id ?? null, refundOfId: t.refund_of_id,
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    notes: t.notes ?? '', tags: t.tags.join(', '),
  };
}

const NONE = '__none';

function PickSelect({ id, value, onChange, options, placeholder, allowNone, invalid }: {
  id: string; value: string | null; onChange: (v: string | null) => void; options: { value: string; label: string }[];
  placeholder: string; allowNone?: boolean; invalid?: boolean;
}) {
  return (
    <Select value={value ?? (allowNone ? NONE : undefined)} onValueChange={(v) => onChange(v === NONE ? null : v)}>
      <SelectTrigger id={id} aria-invalid={invalid || undefined} className="h-10 w-full bg-card">
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {allowNone && <SelectItem value={NONE}>{placeholder}</SelectItem>}
        {options.map((o) => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}
      </SelectContent>
    </Select>
  );
}

export interface EntryPrefill { kind?: EntryKind; refundOf?: string | null; values?: Partial<EntryForm> }

/**
 * Add or edit an entry. Saving uses an Idempotency-Key tied to the exact payload, so pressing Save again
 * after a dropped connection can never record it twice. "Saved" is only shown after the server confirms.
 */
export function EntrySheet({ open, onOpenChange, editId, prefill, onSaved }: {
  open: boolean; onOpenChange: (o: boolean) => void; editId?: string | null; prefill?: EntryPrefill; onSaved?: (t: Transaction) => void;
}) {
  const qc = useQueryClient();
  const { currency, timezone, format } = useDisplayPrefs();
  const accs = useAccounts();
  const pms = usePaymentMethods();
  const editing = useQuery({ queryKey: qk.txn(editId ?? ''), queryFn: () => transactions.get(editId!), enabled: !!editId && open });
  const refundOf = prefill?.refundOf ?? null;
  const original = useQuery({ queryKey: qk.txn(refundOf ?? ''), queryFn: () => transactions.get(refundOf!), enabled: !!refundOf && open });

  const blank = (): EntryForm => ({
    kind: prefill?.kind ?? 'expense', amount: '', currency, title: '', merchant: '', categoryId: null, accountId: null,
    toAccountId: null, paymentMethodId: null, refundOfId: refundOf, date: todayIn(timezone), time: nowTime(), notes: '', tags: '',
    ...prefill?.values,
  });
  const [form, setForm] = useState<EntryForm>(blank);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dups, setDups] = useState<Duplicate[] | null>(null);
  const [more, setMore] = useState(false);
  const lastAttempt = useRef<{ body: string; key: string } | null>(null);
  const initialised = useRef(false);

  // (Re)initialise whenever the sheet opens.
  useEffect(() => {
    if (!open) {
      initialised.current = false;
      return;
    }
    if (initialised.current) return;
    if (editId) {
      if (!editing.data) return;
      setForm(formFromTransaction(editing.data.transaction));
    } else {
      if (!accs.data || (refundOf && !original.data)) return;
      const o = original.data?.transaction;
      const def = accs.data.find((a) => a.is_default && a.is_active);
      const base = blank();
      setForm({
        ...base,
        accountId: base.accountId ?? o?.account?.id ?? def?.id ?? null,
        currency: o?.currency ?? base.currency,
        merchant: base.merchant || o?.merchant || '',
        title: base.title || (o ? `Refund: ${o.display_title}`.slice(0, 120) : ''),
      });
      setMore(!!(prefill?.values?.merchant || prefill?.values?.notes));
    }
    initialised.current = true;
    setErrors({});
    setBanner(null);
    setDups(null);
    lastAttempt.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, editId, editing.data, accs.data, original.data, refundOf]);

  const cats = useCategories(form.kind === 'income' ? 'income' : 'expense');
  const activeCats = (cats.data ?? []).filter((c) => !c.is_archived);
  const accountOptions = useMemo(() => (accs.data ?? []).filter((a) => a.is_active).map((a) => ({ value: a.id, label: `${a.name} · ${a.currency}` })), [accs.data]);
  const pmOptions = (pms.data ?? []).filter((p) => p.is_active).map((p) => ({ value: p.id, label: p.name }));
  const set = <K extends keyof EntryForm>(k: K, v: EntryForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  const t = editing.data?.transaction;
  const o = original.data?.transaction;

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (busy) return;
    const built = buildPayload(form);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    setBanner(null);
    setBusy(true);
    try {
      if (t) {
        const before = buildPayload(formFromTransaction(t));
        const patch = diffPatch(before.ok ? before.payload : {}, built.payload);
        if (Object.keys(patch).length) {
          const saved = t.type === 'transfer'
            ? await transactions.updateTransfer(t.id, { ...patch, version: t.version })
            : await transactions.update(t.id, { ...patch, version: t.version });
          await qc.invalidateQueries();
          toast.success('Changes saved');
          onSaved?.(saved);
        }
        onOpenChange(false);
        return;
      }
      const payload = clean(built.payload);
      const body = JSON.stringify({ k: built.draftKind, payload });
      if (lastAttempt.current?.body !== body) lastAttempt.current = { body, key: crypto.randomUUID() };
      const key = lastAttempt.current.key;
      let result: WriteResult;
      if (built.draftKind === 'transfer') result = await transactions.createTransfer(payload as unknown as TransferInput, key);
      else if (built.draftKind === 'refund') result = await transactions.createRefund(payload as unknown as RefundInput, key);
      else result = await transactions.create(payload as unknown as TransactionInput, key);
      await qc.invalidateQueries();
      toast.success(`${result.transaction.display_title} saved`, { description: formatMinor(result.transaction.amount_minor, result.transaction.currency, format) });
      onSaved?.(result.transaction);
      if (result.possible_duplicates.length && !result.idempotent_replay) setDups(result.possible_duplicates);
      else onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) {
        const map: Record<string, string> = {};
        for (const [k, v] of Object.entries(err.fieldErrors())) map[k === 'from_account_id' ? 'accountId' : k === 'to_account_id' ? 'toAccountId' : k] = v[0];
        setErrors(map);
      }
      setBanner(err instanceof ApiError && err.code === 'version_conflict'
        ? 'This entry was changed somewhere else since you opened it. Your edits were not saved — close and reopen it.'
        : err instanceof ApiError && err.network
          ? `${errorMessage(err)} It may or may not have been saved — press Save again; it will not be recorded twice.`
          : errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const loading = (editId && !editing.data) || (refundOf && !original.data);
  const title = editId ? 'Edit entry' : refundOf ? 'Record a refund' : 'New entry';
  const kinds = editId ? null : refundOf ? null : (['expense', 'income', 'transfer', 'refund'] as EntryKind[]);

  return (
    <ResponsiveSheet
      open={open} onOpenChange={onOpenChange} title={title}
      footer={dups ? (
        <Button className="h-11 w-full" onClick={() => onOpenChange(false)}>Keep both</Button>
      ) : (
        <Button type="submit" form="entry-form" className="h-11 w-full text-[15px]" disabled={!!loading || busy}>
          {busy && <Loader2 className="animate-spin" />}
          {editId ? 'Save changes' : form.kind === 'transfer' ? 'Save transfer' : form.kind === 'refund' ? 'Save refund' : `Save ${form.kind}`}
        </Button>
      )}
    >
      {loading ? (
        <div className="grid place-items-center py-16"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
      ) : dups ? (
        <div className="space-y-4">
          <Notice tone="warning">
            <p className="font-medium">Saved. It looks similar to something already in your ledger.</p>
            <p className="mt-1 text-muted-foreground">Both entries are kept. Delete one from Activity if it was recorded twice.</p>
          </Notice>
          <div className="divide-y">
            {dups.map((d) => (
              <div key={d.transaction.id}>
                <TransactionRow t={d.transaction} showDate />
                <p className="-mt-1 pb-3 text-xs text-muted-foreground">{d.reasons.join(' · ')}</p>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <form id="entry-form" onSubmit={submit} noValidate className="space-y-5">
          {banner && <Notice tone="danger">{banner}</Notice>}
          {kinds && (
            <Segments
              label="Entry type" value={form.kind} className="w-full justify-between [&>button]:flex-1"
              onChange={(k) => setForm((f) => ({ ...f, kind: k, categoryId: null }))}
              options={kinds.map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) }))}
            />
          )}
          {o && (
            <p className="text-sm text-muted-foreground">
              Refund of “{o.display_title}”. Up to {formatMinor(o.refundable_minor, o.currency, format)} can still be refunded.
            </p>
          )}

          <div>
            <label htmlFor="amount" className="eyebrow">Amount · {form.currency}</label>
            <input
              id="amount" inputMode="decimal" autoComplete="off" placeholder="0.00" value={form.amount} autoFocus
              aria-invalid={!!errors.amount || undefined} aria-describedby={errors.amount ? 'amount-error' : undefined}
              onChange={(e) => set('amount', e.target.value)}
              className="num mt-1 w-full border-0 border-b bg-transparent pb-2 font-display text-6xl leading-none outline-none placeholder:text-muted-foreground/40 focus:border-foreground"
            />
            {errors.amount && <p id="amount-error" role="alert" className="mt-1.5 text-xs text-danger">{errors.amount}</p>}
          </div>

          {form.kind === 'transfer' ? (
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="from" label="From account" error={errors.accountId}>
                <PickSelect id="from" value={form.accountId} onChange={(v) => set('accountId', v)} options={accountOptions} placeholder="Choose account" invalid={!!errors.accountId} />
              </FormField>
              <FormField id="to" label="To account" error={errors.toAccountId}>
                <PickSelect id="to" value={form.toAccountId} onChange={(v) => set('toAccountId', v)} options={accountOptions} placeholder="Choose account" invalid={!!errors.toAccountId} />
              </FormField>
              <p className="text-xs text-muted-foreground sm:col-span-2">A transfer moves your own money. It never counts as spending or income.</p>
            </div>
          ) : (form.kind === 'expense' || form.kind === 'income') && (
            <fieldset>
              <legend className="mb-2 text-[13px] text-muted-foreground">Category</legend>
              <div className="flex flex-wrap gap-1.5">
                {activeCats.map((c) => {
                  const on = form.categoryId === c.id;
                  const Icon = iconFor(c.name);
                  return (
                    <button
                      key={c.id} type="button" aria-pressed={on} onClick={() => set('categoryId', on ? null : c.id)}
                      className={cn('inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] transition-all active:scale-95',
                        on ? 'border-foreground bg-foreground text-background' : 'bg-card hover:border-foreground/30')}
                    >
                      <Icon className="size-3.5" strokeWidth={1.7} /> {c.name}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}

          <FormField id="title" label={form.kind === 'transfer' ? 'Note (optional)' : 'Title'} error={errors.title}>
            <Input id="title" value={form.title} maxLength={120} onChange={(e) => set('title', e.target.value)} className="h-10 bg-card"
              placeholder={form.kind === 'expense' ? 'e.g. Dinner' : form.kind === 'income' ? 'e.g. Salary' : ''} />
          </FormField>

          <div className="grid grid-cols-2 gap-3">
            <FormField id="date" label="Date" error={errors.date}>
              <Input id="date" type="date" value={form.date} onChange={(e) => set('date', e.target.value)} className="h-10 bg-card" />
            </FormField>
            <FormField id="time" label="Time" error={errors.time}>
              <Input id="time" type="time" value={form.time} onChange={(e) => set('time', e.target.value)} className="h-10 bg-card" />
            </FormField>
          </div>

          {form.kind !== 'transfer' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField id="account" label="Account">
                <PickSelect id="account" value={form.accountId} onChange={(v) => set('accountId', v)} options={accountOptions} placeholder="No account" allowNone />
              </FormField>
              <FormField id="pm" label="Payment method">
                <PickSelect id="pm" value={form.paymentMethodId} onChange={(v) => set('paymentMethodId', v)} options={pmOptions} placeholder="Not specified" allowNone />
              </FormField>
            </div>
          )}

          <button type="button" className="text-[13px] font-medium underline-offset-4 hover:underline" aria-expanded={more} onClick={() => setMore(!more)}>
            {more ? 'Fewer details' : 'More details'}
          </button>
          {more && (
            <div className="space-y-4">
              {form.kind !== 'transfer' && (
                <FormField id="merchant" label={form.kind === 'income' ? 'From (payer)' : 'Merchant'}>
                  <Input id="merchant" value={form.merchant} maxLength={120} onChange={(e) => set('merchant', e.target.value)} className="h-10 bg-card" />
                </FormField>
              )}
              <FormField id="currency" label="Currency">
                <PickSelect id="currency" value={form.currency} onChange={(v) => v && set('currency', v)} options={CURRENCIES.map((c) => ({ value: c, label: c }))} placeholder="Currency" />
              </FormField>
              <FormField id="tags" label="Tags" hint="Comma separated, e.g. work, trip">
                <Input id="tags" value={form.tags} onChange={(e) => set('tags', e.target.value)} className="h-10 bg-card" />
              </FormField>
              <FormField id="notes" label="Notes">
                <Textarea id="notes" value={form.notes} maxLength={2000} onChange={(e) => set('notes', e.target.value)} className="bg-card" />
              </FormField>
            </div>
          )}
        </form>
      )}
    </ResponsiveSheet>
  );
}
