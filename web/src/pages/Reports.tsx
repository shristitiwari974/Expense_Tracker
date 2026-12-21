import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { transactions } from '../api/endpoints';
import { qk, useDisplayPrefs } from '../data';
import { formatDate, monthRange, todayIn } from '../format';
import { Button, ErrorState, Loading, Money, PageHead, Row } from '../ui/components';

/** Period totals from the ledger's summary endpoint. */
export default function Reports() {
  const { currency, format, timezone, dateFormat } = useDisplayPrefs();
  const [offset, setOffset] = useState(0);
  const r = monthRange(todayIn(timezone), offset);
  const q = useQuery({ queryKey: qk.summary(r.from, r.to, currency), queryFn: () => transactions.summary(r.from, r.to, currency) });
  const s = q.data;

  return (
    <div className="page">
      <PageHead title="Reports" />
      <div className="page-head">
        <Button kind="ghost" onClick={() => setOffset(offset - 1)}>‹ Previous month</Button>
        <h2>{formatDate(r.from, dateFormat)} – {formatDate(r.to, dateFormat)}</h2>
        <Button kind="ghost" onClick={() => setOffset(offset + 1)} disabled={offset >= 0}>Next month ›</Button>
      </div>
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : s ? (
        <div className="card">
          <Row title="Expenses" right={<Money minor={s.expense_total_minor} currency={s.currency} format={format} />} />
          <Row title="Refunds" subtitle="Reduce spending; not income" right={<Money minor={s.refund_total_minor} currency={s.currency} format={format} typeHint="refund" />} />
          <Row title={<strong>Net spending</strong>} right={<strong><Money minor={s.net_spending_minor} currency={s.currency} format={format} /></strong>} />
          <Row title="Income" right={<Money minor={s.income_total_minor} currency={s.currency} format={format} typeHint="income" />} />
          <Row title={<strong>Net cash flow</strong>} right={<strong><Money minor={s.net_cash_flow_minor} currency={s.currency} format={format} /></strong>} />
          <Row title="Transfers" subtitle="Excluded from all totals" right={<span>{s.transfer_count}</span>} />
          <p className="small muted" style={{ marginBottom: 0 }}>
            {s.note} Only {s.currency} entries are included; pending and deleted entries are excluded.
          </p>
        </div>
      ) : null}
    </div>
  );
}
