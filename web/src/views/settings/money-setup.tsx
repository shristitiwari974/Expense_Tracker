/** Accounts, categories, payment methods and recurring rules. */
import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, Plus, Repeat } from 'lucide-react';
import { toast } from 'sonner';
import { accounts, categories, paymentMethods, recurring } from '@/api/endpoints';
import type { Account, AccountType, Category, PaymentKind, PaymentMethod, Recurring } from '@/api/types';
import { qk, useAccounts, useCategories, useDisplayPrefs, usePaymentMethods, useRecurring } from '@/data';
import { ACCOUNT_TYPE_LABELS, errorMessage, formatDate, PAYMENT_KIND_LABELS, todayIn } from '@/format';
import { checkAmount, CURRENCIES, formatMinor } from '@/money';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { ConfirmDialog, FormField, Notice, ResponsiveSheet, Segments } from '@/components/app/overlay';
import { ErrorState, Glyph, RowsSkeleton } from '@/components/app/primitives';
import { cn } from '@/lib/utils';
import { ItemRow, Panel, SimpleSelect } from './parts';

function useAction() {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
      if (ok) toast.success(ok);
      return true;
    } catch (e) {
      setErr(errorMessage(e));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, err, setErr, run };
}

function SaveBar({ busy, onSave, extra }: { busy: boolean; onSave: () => void; extra?: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      {extra}
      <Button className="h-10 flex-1" disabled={busy} onClick={onSave}>{busy && <Loader2 className="animate-spin" />} Save</Button>
    </div>
  );
}

// ---------------------------------------------------------------- accounts

type AccForm = { name: string; type: AccountType; currency: string; institution: string; last4: string; isDefault: boolean };

export function AccountsPanel() {
  const qc = useQueryClient();
  const { currency } = useDisplayPrefs();
  const list = useAccounts();
  const [ed, setEd] = useState<{ acc: Account | null; f: AccForm } | null>(null);
  const a = useAction();
  const set = (p: Partial<AccForm>) => ed && setEd({ ...ed, f: { ...ed.f, ...p } });
  const open = (acc: Account | null) => {
    a.setErr(null);
    setEd({ acc, f: acc ? { name: acc.name, type: acc.type, currency: acc.currency, institution: acc.institution_name ?? '', last4: acc.last4 ?? '', isDefault: acc.is_default }
      : { name: '', type: 'savings_bank', currency, institution: '', last4: '', isDefault: false } });
  };
  async function save() {
    if (!ed) return;
    const f = ed.f;
    if (!f.name.trim()) return a.setErr('Give the account a name.');
    if (f.last4 && !/^\d{4}$/.test(f.last4)) return a.setErr('Last 4 digits must be exactly 4 digits.');
    const body: Record<string, unknown> = { name: f.name.trim(), type: f.type, currency: f.currency, institution_name: f.institution.trim() || null, last4: f.last4 || null };
    if (f.isDefault) body.is_default = true;
    const ok = await a.run(() => (ed.acc ? accounts.update(ed.acc.id, { ...body, version: ed.acc.version }) : accounts.create(body)), ed.acc ? 'Account updated' : 'Account added');
    if (ok) {
      await qc.invalidateQueries({ queryKey: qk.accounts });
      setEd(null);
    }
  }
  async function toggleActive(acc: Account) {
    if (await a.run(() => (acc.is_active ? accounts.deactivate(acc.id) : accounts.reactivate(acc.id)))) {
      await qc.invalidateQueries({ queryKey: qk.accounts });
      setEd(null);
    }
  }
  return (
    <Panel title="Accounts" description="Bank accounts, cards, cash, wallets and UPI. Labels only — nothing is connected to your bank."
      action={<Button size="sm" variant="outline" onClick={() => open(null)}><Plus /> Add account</Button>}>
      {list.isLoading ? <RowsSkeleton rows={3} /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : (
        <div className="divide-y">
          {(list.data ?? []).map((x) => (
            <ItemRow key={x.id} onClick={() => open(x)} muted={!x.is_active}
              leading={<Glyph category={{ id: x.id, name: ACCOUNT_TYPE_LABELS[x.type] ?? x.type, color: x.color }} size="sm" />}
              title={x.name} meta={`${ACCOUNT_TYPE_LABELS[x.type] ?? x.type} · ${x.currency}${x.last4 ? ` · •••• ${x.last4}` : ''}${x.institution_name ? ` · ${x.institution_name}` : ''}`}
              trailing={<span className="flex gap-1.5">{x.is_default && <Badge variant="secondary">Default</Badge>}{!x.is_active && <Badge variant="outline">Inactive</Badge>}</span>} />
          ))}
          {!list.data?.length && <p className="py-4 text-sm text-muted-foreground">No accounts yet.</p>}
        </div>
      )}
      <ResponsiveSheet open={!!ed} onOpenChange={(v) => !v && setEd(null)} title={ed?.acc ? 'Edit account' : 'New account'}
        footer={<SaveBar busy={a.busy} onSave={save} extra={ed?.acc && !ed.acc.is_default && (
          <Button variant="outline" disabled={a.busy} onClick={() => toggleActive(ed.acc!)}>{ed.acc.is_active ? 'Deactivate' : 'Reactivate'}</Button>)} />}>
        {ed && (
          <div className="space-y-4">
            {a.err && <Notice tone="danger">{a.err}</Notice>}
            <FormField id="acc-name" label="Name"><Input id="acc-name" value={ed.f.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. HDFC Savings" /></FormField>
            <FormField id="acc-type" label="Type"><SimpleSelect id="acc-type" value={ed.f.type} onChange={(v) => set({ type: v as AccountType })} options={Object.entries(ACCOUNT_TYPE_LABELS).map(([value, label]) => ({ value, label }))} /></FormField>
            <div className="grid grid-cols-2 gap-3">
              <FormField id="acc-cur" label="Currency"><SimpleSelect id="acc-cur" value={ed.f.currency} onChange={(v) => set({ currency: v })} options={CURRENCIES.map((c) => ({ value: c, label: c }))} /></FormField>
              <FormField id="acc-l4" label="Last 4 digits"><Input id="acc-l4" inputMode="numeric" maxLength={4} value={ed.f.last4} onChange={(e) => set({ last4: e.target.value.replace(/\D/g, '') })} /></FormField>
            </div>
            <FormField id="acc-inst" label="Bank or provider"><Input id="acc-inst" value={ed.f.institution} maxLength={80} onChange={(e) => set({ institution: e.target.value })} /></FormField>
            <label className="flex items-center justify-between gap-4 text-sm">Use as default account<Switch checked={ed.f.isDefault} onCheckedChange={(v) => set({ isDefault: v })} /></label>
          </div>
        )}
      </ResponsiveSheet>
    </Panel>
  );
}

// ---------------------------------------------------------------- categories

const COLORS = ['#17191C', '#B6A7F5', '#8DBF3A', '#E7A07A', '#5B8DEF', '#D9677B', '#3BA99C', '#C9A227'];

export function CategoriesPanel() {
  const qc = useQueryClient();
  const [kind, setKind] = useState<'expense' | 'income'>('expense');
  const list = useCategories(kind, true);
  const [ed, setEd] = useState<{ cat: Category | null; name: string; color: string | null } | null>(null);
  const a = useAction();
  const refresh = () => qc.invalidateQueries({ queryKey: ['categories'] });
  async function save() {
    if (!ed) return;
    if (!ed.name.trim()) return a.setErr('Give the category a name.');
    const ok = await a.run(() => (ed.cat ? categories.update(ed.cat.id, { name: ed.name.trim(), color: ed.color, version: ed.cat.version })
      : categories.create({ kind, name: ed.name.trim(), color: ed.color ?? undefined })), ed.cat ? 'Category updated' : 'Category added');
    if (ok) {
      await refresh();
      setEd(null);
    }
  }
  async function archive(c: Category) {
    if (await a.run(() => (c.is_archived ? categories.restore(c.id) : categories.archive(c.id)))) {
      await refresh();
      setEd(null);
    }
  }
  return (
    <Panel title="Categories" description="Built-in categories can't be renamed; add your own for anything else."
      action={<Button size="sm" variant="outline" onClick={() => { a.setErr(null); setEd({ cat: null, name: '', color: COLORS[1] }); }}><Plus /> Add category</Button>}>
      <Segments size="sm" label="Category type" value={kind} onChange={setKind} options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} />
      {list.isLoading ? <RowsSkeleton rows={4} /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : (
        <div className="mt-3 grid gap-x-6 sm:grid-cols-2">
          {(list.data ?? []).map((c) => (
            <div key={c.id} className="border-b">
              <ItemRow muted={c.is_archived} onClick={c.is_system ? undefined : () => { a.setErr(null); setEd({ cat: c, name: c.name, color: c.color }); }}
                leading={<Glyph category={{ id: c.id, name: c.name, color: c.color }} size="sm" />}
                title={c.name} meta={c.is_system ? 'Built in' : c.is_archived ? 'Archived' : 'Yours'} />
            </div>
          ))}
        </div>
      )}
      <ResponsiveSheet open={!!ed} onOpenChange={(v) => !v && setEd(null)} title={ed?.cat ? 'Edit category' : `New ${kind} category`}
        footer={<SaveBar busy={a.busy} onSave={save} extra={ed?.cat && <Button variant="outline" disabled={a.busy} onClick={() => archive(ed.cat!)}>{ed.cat.is_archived ? 'Restore' : 'Archive'}</Button>} />}>
        {ed && (
          <div className="space-y-5">
            {a.err && <Notice tone="danger">{a.err}</Notice>}
            <FormField id="cat-name" label="Name"><Input id="cat-name" value={ed.name} maxLength={40} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></FormField>
            <fieldset>
              <legend className="mb-2 text-[13px] text-muted-foreground">Colour</legend>
              <div className="flex flex-wrap gap-2">
                {COLORS.map((col) => (
                  <button key={col} type="button" aria-label={`Colour ${col}`} aria-pressed={ed.color === col} onClick={() => setEd({ ...ed, color: col })}
                    className={cn('grid size-8 place-items-center rounded-full ring-offset-2 ring-offset-background transition-all', ed.color === col && 'ring-2 ring-foreground')} style={{ background: col }}>
                    {ed.color === col && <Check className="size-3.5 text-white mix-blend-difference" />}
                  </button>
                ))}
              </div>
            </fieldset>
          </div>
        )}
      </ResponsiveSheet>
    </Panel>
  );
}

// ---------------------------------------------------------------- payment methods

export function PaymentMethodsPanel() {
  const qc = useQueryClient();
  const list = usePaymentMethods();
  const accs = useAccounts();
  const [ed, setEd] = useState<{ pm: PaymentMethod | null; name: string; kind: PaymentKind; accountId: string | null } | null>(null);
  const a = useAction();
  async function save() {
    if (!ed) return;
    if (!ed.name.trim()) return a.setErr('Give it a name, e.g. “HDFC credit card”.');
    const ok = await a.run(() => (ed.pm ? paymentMethods.update(ed.pm.id, { name: ed.name.trim(), kind: ed.kind, account_id: ed.accountId, version: ed.pm.version })
      : paymentMethods.create({ name: ed.name.trim(), kind: ed.kind, account_id: ed.accountId ?? undefined })), 'Payment method saved');
    if (ok) {
      await qc.invalidateQueries({ queryKey: qk.paymentMethods });
      setEd(null);
    }
  }
  async function toggle(pm: PaymentMethod) {
    if (await a.run(() => (pm.is_active ? paymentMethods.deactivate(pm.id) : paymentMethods.reactivate(pm.id)))) {
      await qc.invalidateQueries({ queryKey: qk.paymentMethods });
      setEd(null);
    }
  }
  return (
    <Panel title="Payment methods" description="How you pay: UPI, cards, cash. Shown on each entry and in Reports."
      action={<Button size="sm" variant="outline" onClick={() => { a.setErr(null); setEd({ pm: null, name: '', kind: 'upi', accountId: null }); }}><Plus /> Add method</Button>}>
      {list.isLoading ? <RowsSkeleton rows={3} /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : (
        <div className="divide-y">
          {(list.data ?? []).map((p) => (
            <ItemRow key={p.id} muted={!p.is_active} onClick={() => { a.setErr(null); setEd({ pm: p, name: p.name, kind: p.kind, accountId: p.account_id }); }}
              title={p.name} meta={`${PAYMENT_KIND_LABELS[p.kind] ?? p.kind}${p.account_id ? ` · ${accs.data?.find((x) => x.id === p.account_id)?.name ?? ''}` : ''}`}
              trailing={!p.is_active && <Badge variant="outline">Inactive</Badge>} />
          ))}
          {!list.data?.length && <p className="py-4 text-sm text-muted-foreground">No payment methods yet.</p>}
        </div>
      )}
      <ResponsiveSheet open={!!ed} onOpenChange={(v) => !v && setEd(null)} title={ed?.pm ? 'Edit payment method' : 'New payment method'}
        footer={<SaveBar busy={a.busy} onSave={save} extra={ed?.pm && <Button variant="outline" disabled={a.busy} onClick={() => toggle(ed.pm!)}>{ed.pm.is_active ? 'Deactivate' : 'Reactivate'}</Button>} />}>
        {ed && (
          <div className="space-y-4">
            {a.err && <Notice tone="danger">{a.err}</Notice>}
            <FormField id="pm-name" label="Name"><Input id="pm-name" value={ed.name} maxLength={60} onChange={(e) => setEd({ ...ed, name: e.target.value })} /></FormField>
            <FormField id="pm-kind" label="Kind"><SimpleSelect id="pm-kind" value={ed.kind} onChange={(v) => setEd({ ...ed, kind: v as PaymentKind })} options={Object.entries(PAYMENT_KIND_LABELS).map(([value, label]) => ({ value, label }))} /></FormField>
            <FormField id="pm-acc" label="Linked account (optional)">
              <SimpleSelect id="pm-acc" value={ed.accountId ?? '__none'} onChange={(v) => setEd({ ...ed, accountId: v === '__none' ? null : v })}
                options={[{ value: '__none', label: 'None' }, ...(accs.data ?? []).filter((x) => x.is_active).map((x) => ({ value: x.id, label: x.name }))]} />
            </FormField>
          </div>
        )}
      </ResponsiveSheet>
    </Panel>
  );
}

// ---------------------------------------------------------------- recurring

const FREQ_LABEL: Record<Recurring['frequency'], string> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };
const schedule = (r: Pick<Recurring, 'frequency' | 'interval'>) => (r.interval === 1 ? `Every ${FREQ_LABEL[r.frequency]}` : `Every ${r.interval} ${FREQ_LABEL[r.frequency]}s`);

export function RecurringPanel() {
  const qc = useQueryClient();
  const { currency, format, dateFormat, timezone } = useDisplayPrefs();
  const list = useRecurring();
  const accs = useAccounts();
  const blank = () => ({ type: 'expense' as 'expense' | 'income', amount: '', title: '', frequency: 'monthly' as Recurring['frequency'], interval: '1',
    start: todayIn(timezone), end: '', categoryId: null as string | null, accountId: null as string | null });
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(blank);
  const cats = useCategories(form.type);
  const [record, setRecord] = useState<Recurring | null>(null);
  const key = useRef<{ body: string; key: string } | null>(null);
  const a = useAction();
  const refresh = () => qc.invalidateQueries();

  async function create() {
    const amt = checkAmount(form.amount, currency);
    if (!amt.ok) return a.setErr(amt.error);
    if (!form.title.trim()) return a.setErr('Give it a title, e.g. Rent.');
    const interval = Number(form.interval);
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) return a.setErr('Repeat interval must be 1–365.');
    const body = { type: form.type, amount: amt.normalized, currency, title: form.title.trim(), frequency: form.frequency, interval,
      start_date: form.start, end_date: form.end || undefined, category_id: form.categoryId ?? undefined, account_id: form.accountId ?? undefined };
    const json = JSON.stringify(body);
    if (key.current?.body !== json) key.current = { body: json, key: crypto.randomUUID() };
    if (await a.run(() => recurring.create(body, key.current!.key), 'Recurring rule added')) {
      await refresh();
      setCreating(false);
      setForm(blank());
    }
  }
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    await a.run(fn, ok);
    await refresh();
    setRecord(null);
  };

  return (
    <Panel title="Recurring" description="Reminders for rent, salary and subscriptions. An entry is added only when you press Record."
      action={<Button size="sm" variant="outline" onClick={() => { a.setErr(null); setCreating(true); }}><Plus /> Add recurring</Button>}>
      {a.err && !creating && <Notice tone="danger" className="mb-3">{a.err}</Notice>}
      {list.isLoading ? <RowsSkeleton rows={3} /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : !list.data?.length ? (
        <p className="py-4 text-sm text-muted-foreground">No recurring rules yet.</p>
      ) : (
        <div className="divide-y">
          {list.data.map((r) => (
            <div key={r.id} className="flex flex-wrap items-center gap-3 py-3">
              <span className="grid size-8 place-items-center rounded-md border bg-card"><Repeat className="size-4" strokeWidth={1.6} /></span>
              <div className="min-w-0 flex-1">
                <p className={cn('truncate text-[14.5px] font-medium', !r.is_active && 'text-muted-foreground')}>{r.title ?? 'Untitled'} <span className="num font-normal text-muted-foreground">· {formatMinor(r.amount_minor, r.currency, format)}</span></p>
                <p className="truncate text-xs text-muted-foreground">
                  {schedule(r)}{r.next_occurrence_date ? ` · next ${formatDate(r.next_occurrence_date, dateFormat)}` : ''}{r.is_due ? ' · due' : ''}{!r.is_active ? ' · paused' : ''}
                </p>
              </div>
              <div className="flex gap-1">
                {r.is_active && r.is_due && <Button size="sm" onClick={() => setRecord(r)}>Record</Button>}
                {r.is_active && r.is_due && <Button size="sm" variant="ghost" disabled={a.busy} onClick={() => act(() => recurring.skip(r.id), 'Skipped')}>Skip</Button>}
                <Button size="sm" variant="ghost" disabled={a.busy} onClick={() => act(() => (r.is_active ? recurring.deactivate(r.id) : recurring.activate(r.id)))}>{r.is_active ? 'Pause' : 'Resume'}</Button>
              </div>
            </div>
          ))}
        </div>
      )}
      <ResponsiveSheet open={creating} onOpenChange={setCreating} title="New recurring rule" footer={<SaveBar busy={a.busy} onSave={create} />}>
        <div className="space-y-4">
          {a.err && <Notice tone="danger">{a.err}</Notice>}
          <Segments label="Type" value={form.type} onChange={(v) => setForm({ ...form, type: v, categoryId: null })} options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} />
          <div className="grid grid-cols-2 gap-3">
            <FormField id="r-amt" label={`Amount (${currency})`}><Input id="r-amt" inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} /></FormField>
            <FormField id="r-title" label="Title"><Input id="r-title" value={form.title} maxLength={120} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="Rent" /></FormField>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="r-int" label="Every"><Input id="r-int" inputMode="numeric" value={form.interval} onChange={(e) => setForm({ ...form, interval: e.target.value })} /></FormField>
            <FormField id="r-freq" label="Unit"><SimpleSelect id="r-freq" value={form.frequency} onChange={(v) => setForm({ ...form, frequency: v as Recurring['frequency'] })}
              options={(['daily', 'weekly', 'monthly', 'yearly'] as const).map((f) => ({ value: f, label: FREQ_LABEL[f] }))} /></FormField>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <FormField id="r-start" label="Starts"><Input id="r-start" type="date" value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></FormField>
            <FormField id="r-end" label="Ends (optional)"><Input id="r-end" type="date" value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></FormField>
          </div>
          <FormField id="r-cat" label="Category">
            <SimpleSelect id="r-cat" value={form.categoryId ?? '__none'} onChange={(v) => setForm({ ...form, categoryId: v === '__none' ? null : v })}
              options={[{ value: '__none', label: 'None' }, ...(cats.data ?? []).filter((c) => !c.is_archived).map((c) => ({ value: c.id, label: c.name }))]} />
          </FormField>
          <FormField id="r-acc" label="Account">
            <SimpleSelect id="r-acc" value={form.accountId ?? '__none'} onChange={(v) => setForm({ ...form, accountId: v === '__none' ? null : v })}
              options={[{ value: '__none', label: 'None' }, ...(accs.data ?? []).filter((x) => x.is_active).map((x) => ({ value: x.id, label: x.name }))]} />
          </FormField>
        </div>
      </ResponsiveSheet>
      <ConfirmDialog open={!!record} onOpenChange={(v) => !v && setRecord(null)} title="Record this now?" busy={a.busy} confirmLabel="Record"
        body={record ? `Adds ${record.title ?? 'this entry'} for ${formatMinor(record.amount_minor, record.currency, format)} to your ledger.` : ''}
        onConfirm={() => record && act(() => recurring.record(record.id), 'Recorded')} />
    </Panel>
  );
}
