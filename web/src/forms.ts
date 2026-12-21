/**
 * Pure form → API payload builders (unit-tested). The client validates for fast feedback only;
 * the backend re-validates everything and is the authority.
 */
import { checkAmount } from './money';
import { localDateTimeToIso } from './format';

export type EntryKind = 'expense' | 'income' | 'transfer' | 'refund';

export interface EntryForm {
  kind: EntryKind;
  amount: string;
  currency: string;
  title: string;
  merchant: string;
  categoryId: string | null;
  accountId: string | null;
  toAccountId: string | null;
  paymentMethodId: string | null;
  refundOfId: string | null;
  date: string; // YYYY-MM-DD (local)
  time: string; // HH:MM (local)
  notes: string;
  tags: string;
}

export type BuildResult =
  | { ok: true; draftKind: 'transaction' | 'transfer' | 'refund'; payload: Record<string, unknown> }
  | { ok: false; errors: Record<string, string> };

export function parseTags(s: string): string[] {
  const seen = new Set<string>();
  for (const raw of s.split(/[,#]/)) {
    const t = raw.trim().toLowerCase();
    if (t) seen.add(t);
  }
  return [...seen].slice(0, 20);
}

const opt = (s: string) => (s.trim() ? s.trim() : undefined);

export function buildPayload(f: EntryForm): BuildResult {
  const errors: Record<string, string> = {};
  const amt = checkAmount(f.amount, f.currency);
  if (!amt.ok) errors.amount = amt.error;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date) || Number.isNaN(Date.parse(`${f.date}T00:00:00Z`))) errors.date = 'Use YYYY-MM-DD';
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(f.time)) errors.time = 'Use HH:MM (24-hour)';
  if (f.kind === 'transfer') {
    if (!f.accountId) errors.accountId = 'Choose the account money leaves';
    if (!f.toAccountId) errors.toAccountId = 'Choose the account money arrives in';
    if (f.accountId && f.accountId === f.toAccountId) errors.toAccountId = 'Pick two different accounts';
  }
  if (f.title.length > 120) errors.title = 'Keep the title under 120 characters';
  if (Object.keys(errors).length || !amt.ok) return { ok: false, errors };

  const occurred_at = localDateTimeToIso(f.date, f.time);
  const tags = parseTags(f.tags);
  if (f.kind === 'transfer') {
    return { ok: true, draftKind: 'transfer', payload: {
      amount: amt.normalized, currency: f.currency, from_account_id: f.accountId, to_account_id: f.toAccountId,
      occurred_at, title: opt(f.title), notes: opt(f.notes), tags: tags.length ? tags : undefined,
    } };
  }
  if (f.kind === 'refund') {
    return { ok: true, draftKind: 'refund', payload: {
      amount: amt.normalized, currency: f.currency, refund_of_id: f.refundOfId ?? undefined, occurred_at,
      title: opt(f.title), merchant: opt(f.merchant), account_id: f.accountId ?? undefined,
      payment_method_id: f.paymentMethodId ?? undefined, notes: opt(f.notes), tags: tags.length ? tags : undefined,
    } };
  }
  return { ok: true, draftKind: 'transaction', payload: {
    type: f.kind, amount: amt.normalized, currency: f.currency, occurred_at, title: opt(f.title),
    merchant: opt(f.merchant), category_id: f.categoryId ?? undefined, account_id: f.accountId ?? undefined,
    payment_method_id: f.paymentMethodId ?? undefined, notes: opt(f.notes), tags: tags.length ? tags : undefined,
  } };
}

/** Strip undefined keys so the strict backend models never see them. */
export function clean<T extends Record<string, unknown>>(o: T): T {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;
}

/** For edits: send only fields that changed (null clears an optional field). */
export function diffPatch(before: Record<string, unknown>, after: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(after)) {
    const b = before[k] ?? null;
    const a = v ?? null;
    if (JSON.stringify(a) !== JSON.stringify(b)) out[k] = a;
  }
  return out;
}

/** Rebuild an editable form from a stored draft payload (inverse of buildPayload). */
export function formFromPayload(draftKind: 'transaction' | 'transfer' | 'refund', p: Record<string, any>): EntryForm {
  const iso = typeof p.occurred_at === 'string' ? p.occurred_at : '';
  const kind: EntryKind = draftKind === 'transfer' ? 'transfer' : draftKind === 'refund' ? 'refund' : (p.type === 'income' ? 'income' : 'expense');
  return {
    kind, amount: p.amount ?? '', currency: p.currency ?? 'INR', title: p.title ?? '', merchant: p.merchant ?? '',
    categoryId: p.category_id ?? null, accountId: (draftKind === 'transfer' ? p.from_account_id : p.account_id) ?? null,
    toAccountId: p.to_account_id ?? null, paymentMethodId: p.payment_method_id ?? null, refundOfId: p.refund_of_id ?? null,
    date: iso.slice(0, 10), time: iso.slice(11, 16), notes: p.notes ?? '', tags: Array.isArray(p.tags) ? p.tags.join(', ') : '',
  };
}

export const DRAFT_STATE_LABEL: Record<string, string> = {
  local: 'Saved on this device', syncing: 'Synchronizing…', synced: 'Synced to your ledger', failed: 'Sync failed — needs review',
};
