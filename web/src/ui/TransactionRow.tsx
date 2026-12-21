import type { Transaction } from '../api/types';
import { formatMinor, type NumberFormat } from '../money';
import { Chip, Money, Row } from './components';

const TYPE_LABEL: Record<string, string> = { expense: 'Expense', income: 'Income', refund: 'Refund', transfer: 'Transfer' };

export function subtitleFor(t: Transaction): string {
  if (t.type === 'transfer') return `${t.account?.name ?? '?'} → ${t.counter_account?.name ?? '?'}`;
  return [t.category?.name ?? TYPE_LABEL[t.type], t.account?.name].filter(Boolean).join(' · ');
}

export function TransactionRow({ t, format, link = true }: { t: Transaction; format: NumberFormat; link?: boolean }) {
  const glyph = t.type === 'transfer' ? '⇄' : t.type === 'expense' ? '↑' : '↓';
  return (
    <Row title={t.display_title} subtitle={subtitleFor(t)} to={link ? `/transactions/${t.id}` : undefined}
      left={<span className={`txn-icon ${t.type}`} aria-label={TYPE_LABEL[t.type]}>{glyph}</span>}
      right={<>
        <Money minor={t.amount_minor} currency={t.currency} format={format} typeHint={t.type} signed />
        {t.status === 'pending' ? <Chip label="Pending" tone="warning" /> : null}
        {t.type === 'expense' && t.refunded_minor > 0
          ? <span className="small muted">refunded {formatMinor(t.refunded_minor, t.currency, format)}</span> : null}
      </>} />
  );
}
