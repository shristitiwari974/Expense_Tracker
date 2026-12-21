import { useQuery } from '@tanstack/react-query';
import { transactions } from '../api/endpoints';
import { useAuth } from '../auth/AuthProvider';
import { qk, useDisplayPrefs } from '../data';
import { monthRange, todayIn } from '../format';
import { ButtonLink, EmptyState, ErrorState, Loading, Money, PageHead, Section } from '../ui/components';
import { TransactionRow } from '../ui/TransactionRow';

export default function Home() {
  const { profile, prefs } = useAuth();
  const { currency, format, timezone } = useDisplayPrefs();
  const hide = !!prefs?.privacy?.hide_amounts_on_home;
  const month = monthRange(todayIn(timezone));
  const summary = useQuery({ queryKey: qk.summary(month.from, month.to, currency), queryFn: () => transactions.summary(month.from, month.to, currency) });
  const recent = useQuery({ queryKey: qk.txns({ recent: true }), queryFn: () => transactions.list({}, null, 8) });
  const s = summary.data;
  const amount = (minor: number, cur: string, hint?: string, cls?: string) =>
    hide ? <span className={cls}>••••</span> : <Money minor={minor} currency={cur} format={format} typeHint={hint} className={cls} />;

  return (
    <div className="page">
      <PageHead title={`Hello${profile?.display_name ? `, ${profile.display_name}` : ''}`}>
        <ButtonLink to="/transactions/new">+ Add entry</ButtonLink>
      </PageHead>

      <div className="card">
        <div className="label">Spent this month</div>
        {summary.isLoading ? <Loading /> : summary.error ? <ErrorState error={summary.error} onRetry={() => summary.refetch()} /> : s ? (
          <>
            <div className="display">{amount(s.net_spending_minor, s.currency, undefined)}</div>
            <div className="stat-row">
              <div><div className="small muted">Income</div>{amount(s.income_total_minor, s.currency, 'income')}</div>
              <div style={{ textAlign: 'right' }}><div className="small muted">Net cash flow</div>{amount(s.net_cash_flow_minor, s.currency)}</div>
            </div>
            {s.refund_total_minor ? <div className="small muted" style={{ marginTop: 10 }}>Refunds already subtracted from spending.</div> : null}
          </>
        ) : null}
      </div>

      <Section title="Recent" action={<ButtonLink to="/activity" kind="ghost" small>See all</ButtonLink>}>
        {recent.isLoading ? <Loading /> : recent.error ? <ErrorState error={recent.error} onRetry={() => recent.refetch()} />
          : recent.data?.items.length ? recent.data.items.map((t) => <TransactionRow key={t.id} t={t} format={format} />)
            : <EmptyState title="No entries yet" message="Add your first expense — it takes a few seconds." />}
      </Section>
    </div>
  );
}
