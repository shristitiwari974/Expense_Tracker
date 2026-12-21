import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'motion/react';
import { ArrowRight, ArrowUpRight, Sparkles, Target } from 'lucide-react';
import { useAuth } from '@/auth/AuthProvider';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { BarList, Donut, TrendChart } from '@/components/charts';
import { Segments } from '@/components/app/overlay';
import { PeriodPicker } from '@/components/app/period-picker';
import { EmptyState, ErrorState, Eyebrow, Meter, Reveal, RowsSkeleton, SectionTitle, StatusDot } from '@/components/app/primitives';
import { TransactionRow } from '@/components/app/transaction-row';
import { useMoney, useOverlay, useToday } from '@/hooks/use-app';
import { useBudgets, useRange, useSummary } from '@/hooks/use-ledger';
import { byCategory, daily, insights, topWithOther, type Slice } from '@/lib/analytics';
import { greeting, monthKey, monthOf, previous, previousLabel, type Period } from '@/lib/period';
import { cn } from '@/lib/utils';

export function activityLink(p: Period, extra: Record<string, string> = {}) {
  const q = new URLSearchParams({ from: p.from, to: p.to, ...extra });
  return `/activity?${q}`;
}

function Figure({ label, value, sub, tone, delay = 0 }: { label: string; value: string; sub?: string; tone?: 'positive' | 'negative'; delay?: number }) {
  return (
    <Reveal delay={delay} className="min-w-0 py-4 md:py-0 md:pl-6 first:md:pl-0">
      <Eyebrow>{label}</Eyebrow>
      <p className={cn('num mt-2 text-[26px] font-medium tracking-tight md:text-[28px]', tone === 'positive' && 'text-positive', tone === 'negative' && 'text-danger')}>{value}</p>
      {sub && <p className="mt-1 text-[12.5px] text-muted-foreground">{sub}</p>}
    </Reveal>
  );
}

export default function HomeView() {
  const { profile } = useAuth();
  const today = useToday();
  const money = useMoney();
  const navigate = useNavigate();
  const { open } = useOverlay();
  const [period, setPeriod] = useState<Period>(() => monthOf(today));
  const [mode, setMode] = useState<'daily' | 'cumulative'>('cumulative');
  const prev = previous(period);

  const summary = useSummary(period.from, period.to);
  const range = useRange(period.from, period.to);
  const prevRange = useRange(prev.from, prev.to);
  const budgetMonth = monthKey(period.kind === 'month' ? period.from : today);
  const budgets = useBudgets(budgetMonth);

  const items = range.data?.items ?? [];
  const series = useMemo(() => daily(items, period.from, period.to > today ? today : period.to), [items, period, today]);
  const cats = useMemo(() => topWithOther(byCategory(items), 5), [items]);
  const notes = useMemo(() => insights({
    current: items, previous: prevRange.data?.items ?? [], previousName: previousLabel(period), budgets: budgets.data, today, fmt: (m) => money(m),
  }), [items, prevRange.data, period, budgets.data, today, money]);

  const s = summary.data;
  const overall = budgets.data?.overall;
  const openCategory = (c: Slice) => navigate(activityLink(period, c.key === 'other' ? { type: 'expense' } : c.key === 'none' ? { type: 'expense' } : { category: c.key }));
  const first = (profile?.display_name ?? '').split(/\s+/)[0];

  return (
    <div className="space-y-10 md:space-y-14">
      {/* Welcome */}
      <section className="flex flex-col gap-6 md:flex-row md:items-end md:justify-between">
        <div>
          <Reveal><Eyebrow>{greeting()}{first ? `, ${first}` : ''}</Eyebrow></Reveal>
          <Reveal delay={0.05}>
            <h1 className="mt-3 font-display text-[44px] leading-[0.95] md:text-[68px]">
              Here's what's happening<br className="hidden sm:block" /> <em className="text-muted-foreground">with your money.</em>
            </h1>
          </Reveal>
        </div>
        <Reveal delay={0.1}><PeriodPicker value={period} onChange={setPeriod} today={today} /></Reveal>
      </section>

      {/* Summary: one hero number, three supporting figures */}
      <section aria-label="Summary" className="grid gap-8 border-t pt-8 lg:grid-cols-[1.1fr_1.6fr] lg:gap-12">
        {summary.error ? <ErrorState error={summary.error} onRetry={() => summary.refetch()} className="lg:col-span-2" /> : (
          <>
            <Reveal>
              <Eyebrow>Total expenses</Eyebrow>
              {s ? (
                <p className="num mt-3 font-display text-[64px] leading-[0.9] tracking-tight md:text-[88px]" aria-live="polite">{money(s.net_spending_minor)}</p>
              ) : <Skeleton className="mt-3 h-20 w-64" />}
              <p className="mt-3 text-sm text-muted-foreground">
                {s ? `${s.transaction_count} entries${s.refund_total_minor ? ` · after ${money(s.refund_total_minor)} in refunds` : ''}` : '\u00a0'}
              </p>
            </Reveal>
            <div className="grid grid-cols-2 divide-y md:grid-cols-3 md:divide-x md:divide-y-0 [&>*:nth-child(odd)]:pr-4 md:[&>*]:pr-0">
              <Figure label="Total income" value={s ? money(s.income_total_minor) : '—'} delay={0.05} />
              <Figure label="Net cash flow" value={s ? money(s.net_cash_flow_minor, { sign: s.net_cash_flow_minor > 0 }) : '—'}
                tone={s && s.net_cash_flow_minor < 0 ? 'negative' : s && s.net_cash_flow_minor > 0 ? 'positive' : undefined}
                sub="Income minus spending" delay={0.1} />
              <div className="col-span-2 md:col-span-1">
                {overall ? (
                  <Figure label="Remaining budget" value={money(overall.remaining_minor)} tone={overall.remaining_minor < 0 ? 'negative' : undefined}
                    sub={`${Math.round(Number(overall.percent_used))}% of ${money(overall.amount_minor)} used`} delay={0.15} />
                ) : (
                  <Reveal delay={0.15} className="py-4 md:py-0 md:pl-6">
                    <Eyebrow>Remaining budget</Eyebrow>
                    <Button variant="link" className="mt-1.5 h-auto p-0 text-[15px]" asChild>
                      <Link to="/budgets">Set a monthly budget <ArrowRight className="size-4" /></Link>
                    </Button>
                  </Reveal>
                )}
              </div>
            </div>
          </>
        )}
      </section>

      {/* AI insights */}
      {notes.length > 0 && (
        <section aria-labelledby="insights-h" className="relative overflow-hidden rounded-2xl bg-foreground p-6 text-background md:p-8">
          <div aria-hidden className="pointer-events-none absolute -top-24 -right-24 size-72 rounded-full bg-lime opacity-25 blur-3xl" />
          <div className="relative flex items-center justify-between">
            <p id="insights-h" className="flex items-center gap-2 text-[12px] font-medium tracking-[0.14em] uppercase opacity-70"><Sparkles className="size-3.5" /> Insights</p>
            <Button variant="ghost" size="sm" className="text-background hover:bg-background/10 hover:text-background" asChild>
              <Link to="/ask">Ask about it <ArrowUpRight /></Link>
            </Button>
          </div>
          <ul className="relative mt-5 grid gap-6 md:grid-cols-3 md:gap-8">
            {notes.slice(0, 3).map((n, i) => (
              <motion.li key={n.id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.1 + i * 0.06 }}>
                <p className="font-display text-[24px] leading-[1.1] md:text-[26px]">
                  {n.tone !== 'neutral' && <span className={cn('mr-2 inline-block size-2 -translate-y-1 rounded-full', n.tone === 'danger' ? 'bg-[#ef7a72]' : n.tone === 'warning' ? 'bg-[#f0c060]' : 'bg-lime')} />}
                  {n.title}
                </p>
                <p className="mt-2 text-[13px] opacity-60">{n.detail}</p>
              </motion.li>
            ))}
          </ul>
        </section>
      )}

      {/* Trend + categories */}
      <section className="grid gap-10 lg:grid-cols-[1.65fr_1fr] lg:gap-12">
        <div className="min-w-0">
          <SectionTitle
            title="Spending trend"
            action={<Segments size="sm" label="Chart type" value={mode} onChange={setMode} options={[{ value: 'cumulative', label: 'Running' }, { value: 'daily', label: 'Daily' }]} />}
          />
          <div className="mt-5">
            {range.isLoading ? <Skeleton className="h-[260px] w-full rounded-lg" /> : range.error ? <ErrorState error={range.error} onRetry={() => range.refetch()} /> : (
              <TrendChart data={series} mode={mode} />
            )}
          </div>
          <div className="mt-3 flex gap-4 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5"><span className="size-2 rounded-[2px] bg-chart-1" /> Spending</span>
            {mode === 'daily' && <span className="flex items-center gap-1.5"><span className="size-2 rounded-[2px] bg-chart-2" /> Income</span>}
          </div>
        </div>
        <div className="min-w-0">
          <SectionTitle title="By category" />
          {range.isLoading ? <Skeleton className="mt-5 h-64 w-full rounded-lg" /> : cats.length === 0 ? (
            <EmptyState title="Nothing spent yet" body="Categories appear here as you add expenses." />
          ) : (
            <div className="mt-5 flex flex-col items-center gap-6 sm:flex-row lg:flex-col 2xl:flex-row 2xl:items-start">
              <Donut slices={cats} total={cats.reduce((a, c) => a + c.minor, 0)} size={168} onSelect={openCategory} />
              <div className="w-full min-w-0 flex-1"><BarList slices={cats} colored onSelect={openCategory} /></div>
            </div>
          )}
        </div>
      </section>

      {/* Recent + budgets */}
      <section className="grid gap-10 lg:grid-cols-[1.65fr_1fr] lg:gap-12">
        <div className="min-w-0">
          <SectionTitle title="Recent" action={<Button variant="ghost" size="sm" asChild><Link to="/activity">View all <ArrowRight /></Link></Button>} />
          <div className="mt-2">
            {range.isLoading ? <RowsSkeleton rows={5} /> : items.length === 0 ? (
              <EmptyState
                title="A blank page" body="Tell the assistant what you spent, snap a receipt, or add an entry yourself."
                action={<div className="flex gap-2"><Button asChild><Link to="/ask"><Sparkles /> Ask AI</Link></Button><Button variant="outline" onClick={() => open('new', 'expense')}>Add entry</Button></div>}
              />
            ) : (
              <div className="divide-y">
                {items.slice(0, 7).map((t) => <TransactionRow key={t.id} t={t} showDate onOpen={(x) => open('txn', x.id)} />)}
              </div>
            )}
          </div>
        </div>
        <div className="min-w-0">
          <SectionTitle title="Budgets" action={<Button variant="ghost" size="sm" asChild><Link to="/budgets">Manage <ArrowRight /></Link></Button>} />
          <div className="mt-5">
            {budgets.isLoading ? <Skeleton className="h-40 w-full rounded-lg" /> : budgets.error ? (
              <p className="text-sm text-muted-foreground">Budgets aren't available right now.</p>
            ) : !overall && !budgets.data?.categories.length ? (
              <EmptyState icon={Target} title="No budgets yet" body="Set a monthly limit and see how close you are, category by category."
                action={<Button variant="outline" asChild><Link to="/budgets">Create a budget</Link></Button>} className="py-6" />
            ) : (
              <div className="space-y-5">
                {overall && (
                  <div className="rounded-xl border bg-card p-5">
                    <div className="flex items-baseline justify-between">
                      <Eyebrow>This month</Eyebrow>
                      <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><StatusDot tone={overall.status} /> {overall.status === 'over' ? 'Over budget' : overall.status === 'warning' ? 'Close to limit' : 'On track'}</span>
                    </div>
                    <p className="num mt-3 text-[26px] font-medium tracking-tight">{money(overall.spent_minor)} <span className="text-base font-normal text-muted-foreground">/ {money(overall.amount_minor)}</span></p>
                    <Meter className="mt-4" value={Number(overall.percent_used)} tone={overall.status} label="Monthly budget used" />
                  </div>
                )}
                {budgets.data?.categories.slice(0, 4).map((b) => (
                  <div key={b.id}>
                    <div className="mb-2 flex items-baseline gap-2 text-sm">
                      <span className="truncate">{b.category?.name}</span>
                      {b.status !== 'ok' && <StatusDot tone={b.status} />}
                      <span className="num ml-auto text-muted-foreground">{money(b.spent_minor)} / {money(b.amount_minor)}</span>
                    </div>
                    <Meter value={Number(b.percent_used)} tone={b.status} label={`${b.category?.name} budget used`} />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
