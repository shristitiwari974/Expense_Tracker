import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { accounts, categories, paymentMethods, recurring } from '../api/endpoints';
import type { Account, AccountType, Category, PaymentKind, PaymentMethod, Recurring } from '../api/types';
import { qk, useAccounts, useCategories, useDisplayPrefs, usePaymentMethods, useRecurring } from '../data';
import { ACCOUNT_TYPE_LABELS, errorMessage, formatDate, PAYMENT_KIND_LABELS, todayIn } from '../format';
import { checkAmount, CURRENCIES, formatMinor } from '../money';
import {
  Banner, Button, Chip, ConfirmModal, EmptyState, ErrorState, Field, Loading, Modal, PageHead, Row, Section, Segmented, Select, Toggle,
} from '../ui/components';

/* ---------------------------------------------------------------- Accounts */

type AccForm = { name: string; type: AccountType; currency: string; institution: string; last4: string; isDefault: boolean };

export function AccountsPage() {
  const qc = useQueryClient();
  const { currency } = useDisplayPrefs();
  const list = useAccounts();
  const [editing, setEditing] = useState<{ acc: Account | null; form: AccForm } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const setF = (patch: Partial<AccForm>) => editing && setEditing({ ...editing, form: { ...editing.form, ...patch } });

  const open = (acc: Account | null) => {
    setErr(null);
    setEditing({ acc, form: acc
      ? { name: acc.name, type: acc.type, currency: acc.currency, institution: acc.institution_name ?? '', last4: acc.last4 ?? '', isDefault: acc.is_default }
      : { name: '', type: 'savings_bank', currency, institution: '', last4: '', isDefault: false } });
  };

  async function save() {
    if (!editing) return;
    const f = editing.form;
    if (!f.name.trim()) return setErr('Give the account a name.');
    if (f.last4 && !/^\d{4}$/.test(f.last4)) return setErr('Last 4 digits must be exactly 4 digits.');
    setBusy(true);
    setErr(null);
    const body: Record<string, unknown> = { name: f.name.trim(), type: f.type, currency: f.currency,
      institution_name: f.institution.trim() || null, last4: f.last4 || null };
    if (f.isDefault) body.is_default = true;
    try {
      if (editing.acc) await accounts.update(editing.acc.id, { ...body, version: editing.acc.version });
      else await accounts.create(body);
      await qc.invalidateQueries({ queryKey: qk.accounts });
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(acc: Account) {
    setBusy(true);
    try {
      await (acc.is_active ? accounts.deactivate(acc.id) : accounts.reactivate(acc.id));
      await qc.invalidateQueries({ queryKey: qk.accounts });
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page">
      <PageHead title="Accounts"><Button onClick={() => open(null)}>Add account</Button></PageHead>
      <p className="muted">Accounts are labels for where money sits. Balances are not tracked from your bank — nothing is connected to it.</p>
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} />
        : list.data?.length ? list.data.map((a) => (
          <Row key={a.id} title={a.name} subtitle={`${ACCOUNT_TYPE_LABELS[a.type]}${a.last4 ? ` ··${a.last4}` : ''} · ${a.currency}`} onClick={() => open(a)}
            right={<div style={{ display: 'flex', gap: 6 }}>
              {a.is_default ? <Chip label="Default" tone="info" /> : null}
              {!a.is_active ? <Chip label="Inactive" tone="warning" /> : null}
            </div>} />
        )) : <EmptyState title="No accounts yet" message="Add the bank accounts, cards, wallets or cash you spend from." />}

      <Modal open={!!editing} title={editing?.acc ? 'Edit account' : 'New account'} onClose={() => setEditing(null)}>
        {editing ? (
          <>
            {err ? <Banner text={err} tone="danger" /> : null}
            <Field label="Name" value={editing.form.name} onChange={(s) => setF({ name: s })} maxLength={60} autoFocus />
            <Select label="Type" value={editing.form.type} onChange={(v) => v && setF({ type: v })}
              options={Object.entries(ACCOUNT_TYPE_LABELS).map(([value, label]) => ({ value: value as AccountType, label }))} />
            <Select label="Currency" value={editing.form.currency} onChange={(v) => v && setF({ currency: v })}
              options={CURRENCIES.map((x) => ({ value: x, label: x }))} />
            <Field label="Bank / provider (optional)" value={editing.form.institution} maxLength={60} onChange={(s) => setF({ institution: s })} />
            <Field label="Last 4 digits (optional)" value={editing.form.last4} inputMode="numeric" maxLength={4}
              hint="Only the last four digits. Never enter a full card or account number."
              onChange={(s) => setF({ last4: s.replace(/\D/g, '') })} />
            <Toggle label="Default account" checked={editing.form.isDefault} disabled={editing.acc?.is_default}
              onChange={(v) => setF({ isDefault: v })} />
            <div className="modal-actions">
              {editing.acc ? (
                <Button kind="secondary" onClick={() => toggleActive(editing.acc!)} disabled={busy}>
                  {editing.acc.is_active ? 'Deactivate' : 'Reactivate'}
                </Button>
              ) : null}
              <Button onClick={save} loading={busy}>Save</Button>
            </div>
          </>
        ) : null}
      </Modal>
    </div>
  );
}

/* ---------------------------------------------------------------- Categories */

const COLORS = ['#1F5C4A', '#3B5BDB', '#B4232A', '#9A6700', '#7048E8', '#0C8599', '#5C5F66'];

export function CategoriesPage() {
  const qc = useQueryClient();
  const [kind, setKind] = useState<'expense' | 'income'>('expense');
  const list = useCategories(kind, true);
  const [editing, setEditing] = useState<{ cat: Category | null; name: string; color: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['categories'] });

  async function save() {
    if (!editing) return;
    if (!editing.name.trim()) return setErr('Enter a name.');
    setBusy(true);
    setErr(null);
    try {
      if (editing.cat) await categories.update(editing.cat.id, { name: editing.name.trim(), color: editing.color, version: editing.cat.version });
      else await categories.create({ kind, name: editing.name.trim(), color: editing.color ?? undefined });
      await refresh();
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function setArchived(cat: Category, archived: boolean) {
    setBusy(true);
    try {
      await (archived ? categories.archive(cat.id) : categories.restore(cat.id));
      await refresh();
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const row = (c: Category) => (
    <Row key={c.id} title={c.name} subtitle={c.is_system ? 'Built-in' : 'Custom'}
      left={<span style={{ width: 12, height: 12, borderRadius: 6, background: c.color ?? '#999', flexShrink: 0 }} />}
      onClick={c.is_system ? undefined : () => { setErr(null); setEditing({ cat: c, name: c.name, color: c.color }); }}
      right={c.is_system ? <Chip label="Default" /> : <span className="muted">›</span>} />
  );
  const active = (list.data ?? []).filter((c) => !c.is_archived);
  const archived = (list.data ?? []).filter((c) => c.is_archived);

  return (
    <div className="page">
      <PageHead title="Categories">
        <Button onClick={() => { setErr(null); setEditing({ cat: null, name: '', color: COLORS[0] }); }}>Add {kind} category</Button>
      </PageHead>
      <Segmented label="Category kind" options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} value={kind} onChange={setKind} />
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : (
        <>
          <Section title="Active">{active.map(row)}</Section>
          {archived.length ? <Section title="Archived">{archived.map(row)}</Section> : null}
        </>
      )}
      <p className="small muted">Built-in categories can't be renamed or removed. Archiving keeps past entries intact and hides the category from new ones.</p>

      <Modal open={!!editing} title={editing?.cat ? 'Edit category' : 'New category'} onClose={() => setEditing(null)}>
        {editing ? (
          <>
            {err ? <Banner text={err} tone="danger" /> : null}
            <Field label="Name" value={editing.name} onChange={(s) => setEditing({ ...editing, name: s })} maxLength={40} autoFocus />
            <div className="label" style={{ textTransform: 'none', marginBottom: 6 }}>Colour</div>
            <div className="chips">
              {COLORS.map((col) => (
                <button key={col} type="button" aria-label={`Colour ${col}`} aria-pressed={editing.color === col}
                  onClick={() => setEditing({ ...editing, color: col })}
                  style={{ width: 32, height: 32, borderRadius: 16, background: col, cursor: 'pointer',
                    border: editing.color === col ? '3px solid var(--text)' : '3px solid transparent' }} />
              ))}
            </div>
            <div className="modal-actions">
              {editing.cat ? (
                <Button kind="secondary" disabled={busy} onClick={() => setArchived(editing.cat!, !editing.cat!.is_archived)}>
                  {editing.cat.is_archived ? 'Restore' : 'Archive'}
                </Button>
              ) : null}
              <Button onClick={save} loading={busy}>Save</Button>
            </div>
          </>
        ) : null}
      </Modal>
    </div>
  );
}

/* ---------------------------------------------------------------- Payment methods */

export function PaymentMethodsPage() {
  const qc = useQueryClient();
  const list = usePaymentMethods();
  const accs = useAccounts();
  const [editing, setEditing] = useState<{ pm: PaymentMethod | null; name: string; kind: PaymentKind; accountId: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: qk.paymentMethods });

  async function save() {
    if (!editing) return;
    if (!editing.name.trim()) return setErr('Enter a name.');
    setBusy(true);
    setErr(null);
    try {
      if (editing.pm) {
        await paymentMethods.update(editing.pm.id, { name: editing.name.trim(), kind: editing.kind, account_id: editing.accountId, version: editing.pm.version });
      } else {
        await paymentMethods.create({ name: editing.name.trim(), kind: editing.kind, account_id: editing.accountId ?? undefined });
      }
      await refresh();
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(pm: PaymentMethod) {
    setBusy(true);
    try {
      await (pm.is_active ? paymentMethods.deactivate(pm.id) : paymentMethods.reactivate(pm.id));
      await refresh();
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const accName = (id: string | null) => accs.data?.find((a) => a.id === id)?.name;

  return (
    <div className="page">
      <PageHead title="Payment methods">
        <Button onClick={() => { setErr(null); setEditing({ pm: null, name: '', kind: 'upi', accountId: null }); }}>Add payment method</Button>
      </PageHead>
      <p className="muted">How you paid (UPI, card, cash…). This is separate from the account the money came from.</p>
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} />
        : list.data?.length ? list.data.map((pm) => (
          <Row key={pm.id} title={pm.name} subtitle={[PAYMENT_KIND_LABELS[pm.kind], accName(pm.account_id)].filter(Boolean).join(' · ')}
            onClick={() => { setErr(null); setEditing({ pm, name: pm.name, kind: pm.kind, accountId: pm.account_id }); }}
            right={!pm.is_active ? <Chip label="Inactive" tone="warning" /> : <span className="muted">›</span>} />
        )) : <EmptyState title="No payment methods yet" message="Add the ways you usually pay, like UPI or a credit card." />}

      <Modal open={!!editing} title={editing?.pm ? 'Edit payment method' : 'New payment method'} onClose={() => setEditing(null)}>
        {editing ? (
          <>
            {err ? <Banner text={err} tone="danger" /> : null}
            <Field label="Name" value={editing.name} onChange={(s) => setEditing({ ...editing, name: s })} maxLength={60} autoFocus
              placeholder="e.g. Google Pay" />
            <Select label="Kind" value={editing.kind} onChange={(v) => v && setEditing({ ...editing, kind: v })}
              options={Object.entries(PAYMENT_KIND_LABELS).map(([value, label]) => ({ value: value as PaymentKind, label }))} />
            <Select label="Linked account (optional)" value={editing.accountId} allowNone placeholder="None"
              options={(accs.data ?? []).filter((a) => a.is_active).map((a) => ({ value: a.id, label: a.name }))}
              onChange={(v) => setEditing({ ...editing, accountId: v })} />
            <div className="modal-actions">
              {editing.pm ? (
                <Button kind="secondary" disabled={busy} onClick={() => toggle(editing.pm!)}>{editing.pm.is_active ? 'Deactivate' : 'Reactivate'}</Button>
              ) : null}
              <Button onClick={save} loading={busy}>Save</Button>
            </div>
          </>
        ) : null}
      </Modal>
    </div>
  );
}

/* ---------------------------------------------------------------- Recurring */

type Freq = Recurring['frequency'];
const FREQ_LABEL: Record<Freq, string> = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' };

function describeSchedule(r: Pick<Recurring, 'frequency' | 'interval'>): string {
  return r.interval === 1 ? `Every ${FREQ_LABEL[r.frequency]}` : `Every ${r.interval} ${FREQ_LABEL[r.frequency]}s`;
}

export function RecurringPage() {
  const qc = useQueryClient();
  const { currency, format, dateFormat, timezone } = useDisplayPrefs();
  const list = useRecurring();
  const accs = useAccounts();
  const blank = () => ({ type: 'expense' as 'expense' | 'income', amount: '', title: '', frequency: 'monthly' as Freq, interval: '1',
    start: todayIn(timezone), end: '', categoryId: null as string | null, accountId: null as string | null });
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState(blank);
  const cats = useCategories(form.type);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmRecord, setConfirmRecord] = useState<Recurring | null>(null);
  const createKey = useRef<{ body: string; key: string } | null>(null);
  const refresh = () => qc.invalidateQueries();

  async function create() {
    const amt = checkAmount(form.amount, currency);
    if (!amt.ok) return setErr(amt.error);
    if (!form.title.trim()) return setErr('Give it a title, e.g. Rent.');
    const interval = Number(form.interval);
    if (!Number.isInteger(interval) || interval < 1 || interval > 365) return setErr('Repeat interval must be 1–365.');
    const body = { type: form.type, amount: amt.normalized, currency, title: form.title.trim(), frequency: form.frequency,
      interval, start_date: form.start, end_date: form.end || undefined, category_id: form.categoryId ?? undefined,
      account_id: form.accountId ?? undefined };
    const json = JSON.stringify(body);
    if (createKey.current?.body !== json) createKey.current = { body: json, key: crypto.randomUUID() };
    setBusy(true);
    setErr(null);
    try {
      await recurring.create(body, createKey.current.key);
      await refresh();
      setCreating(false);
      setForm(blank());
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

  return (
    <div className="page">
      <PageHead title="Recurring"><Button onClick={() => { setErr(null); setCreating(true); }}>Add recurring</Button></PageHead>
      <p className="muted">Recurring rules are reminders, not payments. An entry is added to your ledger only when you click “Record”.</p>
      {err && !creating ? <Banner text={err} tone="danger" /> : null}
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} />
        : list.data?.length ? list.data.map((r) => (
          <div key={r.id} style={{ borderBottom: '1px solid var(--border)', paddingBottom: 8, marginBottom: 8 }}>
            <Row title={r.title ?? 'Recurring'}
              subtitle={`${describeSchedule(r)}${r.next_occurrence_date ? ` · next ${formatDate(r.next_occurrence_date, dateFormat)}` : ' · ended'}`}
              right={<span className="tabular">{formatMinor(r.amount_minor, r.currency, format)}</span>} />
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
              {r.is_due ? <Chip label="Due" tone="warning" /> : null}
              {!r.is_active ? <Chip label="Paused" /> : null}
              {r.is_due && r.is_active ? <Button kind="secondary" small onClick={() => setConfirmRecord(r)}>Record</Button> : null}
              {r.is_due && r.is_active ? <Button kind="ghost" small disabled={busy} onClick={() => act(() => recurring.skip(r.id))}>Skip</Button> : null}
              <Button kind="ghost" small disabled={busy}
                onClick={() => act(() => (r.is_active ? recurring.deactivate(r.id) : recurring.activate(r.id)))}>{r.is_active ? 'Pause' : 'Resume'}</Button>
            </div>
          </div>
        )) : <EmptyState title="No recurring entries" message="Add rent, salary or subscriptions so you never forget to record them." />}

      <ConfirmModal open={!!confirmRecord} title="Record this occurrence?" confirmLabel="Record" loading={busy}
        onCancel={() => setConfirmRecord(null)} onConfirm={() => confirmRecord && act(() => recurring.record(confirmRecord.id))}
        message={confirmRecord ? `Adds ${formatMinor(confirmRecord.amount_minor, confirmRecord.currency, format)} “${confirmRecord.title}” dated ${confirmRecord.next_occurrence_date ? formatDate(confirmRecord.next_occurrence_date, dateFormat) : ''} to your ledger. Recording the same date twice is impossible.` : ''} />

      <Modal open={creating} title="New recurring entry" onClose={() => setCreating(false)}>
        {err ? <Banner text={err} tone="danger" /> : null}
        <Segmented label="Type" options={[{ value: 'expense', label: 'Expense' }, { value: 'income', label: 'Income' }]} value={form.type}
          onChange={(t) => setForm({ ...form, type: t, categoryId: null })} />
        <Field label={`Amount (${currency})`} value={form.amount} onChange={(s) => setForm({ ...form, amount: s })} inputMode="decimal" autoFocus />
        <Field label="Title" value={form.title} onChange={(s) => setForm({ ...form, title: s })} placeholder="e.g. Rent" maxLength={120} />
        <Select label="Category" value={form.categoryId} allowNone placeholder="None"
          options={(cats.data ?? []).filter((c) => !c.is_archived).map((c) => ({ value: c.id, label: c.name }))}
          onChange={(v) => setForm({ ...form, categoryId: v })} />
        <Select label="Account" value={form.accountId} allowNone placeholder="None"
          options={(accs.data ?? []).filter((a) => a.is_active).map((a) => ({ value: a.id, label: a.name }))}
          onChange={(v) => setForm({ ...form, accountId: v })} />
        <div className="grid-2">
          <Field label="Every" value={form.interval} inputMode="numeric" onChange={(s) => setForm({ ...form, interval: s.replace(/\D/g, '') })} />
          <Select label="Unit" value={form.frequency} onChange={(v) => v && setForm({ ...form, frequency: v })}
            options={(Object.keys(FREQ_LABEL) as Freq[]).map((f) => ({ value: f, label: `${FREQ_LABEL[f]}(s)` }))} />
        </div>
        <div className="grid-2">
          <Field label="Starts" type="date" value={form.start} onChange={(s) => setForm({ ...form, start: s })} />
          <Field label="Ends (optional)" type="date" value={form.end} onChange={(s) => setForm({ ...form, end: s })} />
        </div>
        <Button block onClick={create} loading={busy}>Save rule</Button>
      </Modal>
    </div>
  );
}
