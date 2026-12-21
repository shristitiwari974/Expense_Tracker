import { useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { History, Loader2, Pencil, RotateCcw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import { transactions } from '@/api/endpoints';
import type { Transaction } from '@/api/types';
import { qk, useDisplayPrefs } from '@/data';
import { errorMessage, formatDate } from '@/format';
import { formatMinor } from '@/money';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import { ConfirmDialog, Notice, ResponsiveSheet } from './overlay';
import { Amount, ErrorState, Glyph, txnSign, txnTone } from './primitives';
import { TransactionRow } from './transaction-row';

const SOURCE_LABEL: Record<string, string> = {
  manual: 'Added by you', ai_agent: 'Added by the AI assistant', recurring: 'From a recurring rule',
  offline_draft: 'Synced from an offline draft', import: 'Imported',
};
const EVENT_LABEL: Record<string, string> = {
  created: 'Created', updated: 'Edited', deleted: 'Deleted', refund_linked: 'Refund linked', refund_unlinked: 'Refund unlinked', refund_changed: 'Linked refund changed',
};
const ACTOR_LABEL: Record<string, string> = { user: 'you', ai_agent: 'AI assistant, for you', system: 'the app' };
const eventLabel = (e: string) => EVENT_LABEL[e] ?? EVENT_LABEL[e.slice(e.lastIndexOf('_') + 1)] ?? e;

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[120px_1fr] gap-3 py-2.5 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-right sm:text-left">{children}</dd>
    </div>
  );
}

export function TransactionDrawer({ id, onClose, onEdit, onRefund, onOpen }: {
  id: string | null; onClose: () => void; onEdit: (id: string) => void; onRefund: (id: string) => void; onOpen: (t: Transaction) => void;
}) {
  const qc = useQueryClient();
  const { format, dateFormat } = useDisplayPrefs();
  const detail = useQuery({ queryKey: qk.txn(id ?? ''), queryFn: () => transactions.get(id!), enabled: !!id });
  const [history, setHistory] = useState(false);
  const audit = useQuery({ queryKey: qk.audit(id ?? ''), queryFn: () => transactions.audit(id!), enabled: !!id && history });
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const d = detail.data;
  const t = d?.transaction;
  const liveRefunds = d?.linked_refunds.filter((r) => !r.is_deleted) ?? [];

  async function remove() {
    if (!t) return;
    setBusy(true);
    setError(null);
    try {
      await transactions.remove(t.id, t.version, liveRefunds.length > 0);
      await qc.invalidateQueries();
      toast('Entry deleted', { description: `${t.display_title} · ${formatMinor(t.amount_minor, t.currency, format)}` });
      setConfirm(false);
      onClose();
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'version_conflict' ? 'This entry changed somewhere else. Check it again before deleting.' : errorMessage(e));
      setConfirm(false);
      void detail.refetch();
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveSheet
      open={!!id} onOpenChange={(o) => !o && onClose()} title={t?.display_title ?? 'Entry'} hideTitle
      footer={t && !t.is_deleted ? (
        <div className="flex gap-2">
          <Button variant="outline" className="h-10 flex-1" onClick={() => setConfirm(true)}><Trash2 /> Delete</Button>
          <Button className="h-10 flex-1" onClick={() => onEdit(t.id)}><Pencil /> Edit</Button>
        </div>
      ) : undefined}
    >
      {detail.isLoading ? (
        <div className="grid place-items-center py-20"><Loader2 className="size-5 animate-spin text-muted-foreground" /></div>
      ) : detail.error || !t ? (
        <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
      ) : (
        <div className="space-y-6">
          {error && <Notice tone="danger">{error}</Notice>}
          <div className="flex flex-col items-start gap-4 pt-1">
            <Glyph category={t.category} type={t.type} size="lg" />
            <div>
              <p className="eyebrow">{t.type}{t.status === 'pending' ? ' · pending, not counted yet' : ''}</p>
              <h2 className="mt-1.5 text-xl font-medium tracking-tight">{t.display_title}</h2>
            </div>
            <Amount
              value={`${txnSign(t.type)}${formatMinor(t.amount_minor, t.currency, format)}`} tone={txnTone(t.type)}
              className="font-display text-6xl leading-none tracking-tight"
            />
          </div>

          <dl className="divide-y border-y">
            <Field label="Date">{formatDate(t.occurred_on_local, dateFormat)} · {new Date(t.occurred_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Field>
            {t.type === 'transfer' ? (
              <Field label="Accounts">{t.account?.name ?? '—'} → {t.counter_account?.name ?? '—'}</Field>
            ) : (
              <>
                <Field label="Category">{t.category?.name ?? 'Uncategorised'}</Field>
                <Field label={t.type === 'income' ? 'From' : 'Merchant'}>{t.merchant ?? '—'}</Field>
                <Field label="Payment method">{t.payment_method?.name ?? '—'}</Field>
                <Field label="Account">{t.account?.name ?? '—'}</Field>
              </>
            )}
            {t.description && <Field label="Description">{t.description}</Field>}
            <Field label="Source">{SOURCE_LABEL[t.source] ?? t.source}</Field>
            {t.tags.length > 0 && <Field label="Tags">{t.tags.map((x) => `#${x}`).join(' ')}</Field>}
            {t.notes && <Field label="Notes"><span className="whitespace-pre-wrap">{t.notes}</span></Field>}
            <Field label="Receipt">{t.attachment_ref ? 'Attached' : <span className="text-muted-foreground">None stored</span>}</Field>
          </dl>

          {t.type === 'expense' && (
            <section aria-label="Refunds" className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="eyebrow">Refunds</p>
                {t.refundable_minor > 0 && !t.is_deleted && (
                  <Button variant="ghost" size="sm" onClick={() => onRefund(t.id)}><RotateCcw /> Record refund</Button>
                )}
              </div>
              <p className="text-sm text-muted-foreground">
                Refunded <span className="num text-foreground">{formatMinor(t.refunded_minor, t.currency, format)}</span> · refundable{' '}
                <span className="num text-foreground">{formatMinor(t.refundable_minor, t.currency, format)}</span>
              </p>
              {liveRefunds.map((r) => <TransactionRow key={r.id} t={r} onOpen={onOpen} showDate compact />)}
            </section>
          )}
          {d.original_expense && (
            <section aria-label="Refund of" className="space-y-1">
              <p className="eyebrow">Refund of</p>
              <TransactionRow t={d.original_expense} onOpen={onOpen} showDate compact />
            </section>
          )}
          {d.possible_duplicates.length > 0 && (
            <Notice tone="warning">
              <p className="mb-1 font-medium">Possible duplicate</p>
              {d.possible_duplicates.map((x) => (
                <div key={x.transaction.id}>
                  <TransactionRow t={x.transaction} onOpen={onOpen} showDate compact />
                  <p className="-mt-1 pb-1 text-xs text-muted-foreground">{x.reasons.join(' · ')}</p>
                </div>
              ))}
            </Notice>
          )}

          <Separator />
          <div>
            <Button variant="ghost" size="sm" className="-ml-2" aria-expanded={history} onClick={() => setHistory(!history)}>
              <History /> {history ? 'Hide change history' : 'Change history'}
            </Button>
            {history && (audit.isLoading ? <Loader2 className="mt-3 size-4 animate-spin" /> : audit.error ? <ErrorState error={audit.error} /> : (
              <ol className="mt-3 space-y-3 border-l pl-4">
                {(audit.data ?? []).map((a) => (
                  <li key={a.seq} className="relative text-sm">
                    <span className="absolute top-1.5 -left-[21px] size-2 rounded-full border-2 border-background bg-foreground" aria-hidden />
                    <p>{eventLabel(a.event_type)}{a.changed_fields.length ? `: ${a.changed_fields.join(', ')}` : ''}</p>
                    <p className="text-xs text-muted-foreground">{new Date(a.created_at).toLocaleString()} · by {ACTOR_LABEL[a.actor_type] ?? a.actor_type}</p>
                  </li>
                ))}
              </ol>
            ))}
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirm} onOpenChange={setConfirm} title="Delete this entry?" danger busy={busy} confirmLabel="Delete" onConfirm={remove}
        body="It will be removed from your totals and lists. Its change history is kept."
      >
        {liveRefunds.length > 0 && <Notice tone="warning">{liveRefunds.length} linked refund{liveRefunds.length > 1 ? 's' : ''} will be deleted with it.</Notice>}
        {t?.type === 'transfer' && <p className="text-sm text-muted-foreground">Both sides of the transfer are removed together.</p>}
      </ConfirmDialog>
    </ResponsiveSheet>
  );
}
