import { memo } from 'react';
import { ChevronRight, Clock } from 'lucide-react';
import type { Transaction } from '@/api/types';
import { formatDate } from '@/format';
import { formatMinor } from '@/money';
import { useDisplayPrefs } from '@/data';
import { cn } from '@/lib/utils';
import { Amount, Glyph, txnSign, txnTone } from './primitives';

export function metaFor(t: Transaction): string {
  if (t.type === 'transfer') return `${t.account?.name ?? '—'} → ${t.counter_account?.name ?? '—'}`;
  const parts = [t.category?.name ?? (t.type === 'refund' ? 'Refund' : 'Uncategorised')];
  if (t.payment_method) parts.push(t.payment_method.name);
  else if (t.account) parts.push(t.account.name);
  return parts.join(' · ');
}

/**
 * One ledger line. Renders as a button that opens the details drawer. `showDate` adds the date to the
 * meta line (used where rows are not grouped by day).
 */
export const TransactionRow = memo(function TransactionRow({ t, onOpen, showDate, compact, className }: {
  t: Transaction; onOpen?: (t: Transaction) => void; showDate?: boolean; compact?: boolean; className?: string;
}) {
  const { format, dateFormat } = useDisplayPrefs();
  const amount = `${txnSign(t.type)}${formatMinor(t.amount_minor, t.currency, format)}`;
  const label = `${t.display_title}, ${t.type}, ${amount}, ${formatDate(t.occurred_on_local, dateFormat)}`;
  const body = (
    <>
      <Glyph category={t.category} type={t.type} size={compact ? 'sm' : 'md'} className={onOpen ? 'transition-transform duration-300 group-hover:scale-105' : undefined} />
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <p className="truncate text-[15px] font-medium leading-tight">{t.display_title}</p>
          {t.status === 'pending' && (
            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-warning-soft px-1.5 py-0.5 text-[10px] font-medium text-warning">
              <Clock className="size-3" /> Pending
            </span>
          )}
        </div>
        <p className="mt-1 truncate text-[13px] text-muted-foreground">
          {t.merchant && t.merchant !== t.display_title ? `${t.merchant} · ` : ''}{metaFor(t)}
          {showDate ? ` · ${formatDate(t.occurred_on_local, dateFormat)}` : ''}
        </p>
      </div>
      <Amount value={amount} tone={txnTone(t.type)} className={cn('text-[15px] font-medium transition-transform duration-300', onOpen && 'group-hover:-translate-x-1', t.status === 'pending' && 'opacity-60')} />
      {onOpen && <ChevronRight aria-hidden className="-ml-2 size-4 shrink-0 -translate-x-1 text-muted-foreground opacity-0 transition-all duration-300 group-hover:translate-x-0 group-hover:opacity-100" />}
    </>
  );
  const cls = cn('group flex w-full items-center gap-3.5 py-3 text-left', className);
  if (!onOpen) return <div className={cls}>{body}</div>;
  return (
    <button
      type="button" aria-label={label} onClick={() => onOpen(t)}
      className={cn(cls, '-mx-2 rounded-lg px-2 transition-colors hover:bg-secondary/70 focus-visible:bg-secondary focus-visible:outline-none active:scale-[0.995]')}
      style={{ width: 'calc(100% + 1rem)' }}
    >
      {body}
    </button>
  );
});
