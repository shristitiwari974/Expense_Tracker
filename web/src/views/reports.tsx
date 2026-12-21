import { useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, Download, FileDown, GitCompareArrows, Sparkles, Target } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { BarList, Donut, MonthlyChart, TrendChart } from '@/components/charts';
import { Segments } from '@/components/app/overlay';
import { PeriodPicker } from '@/components/app/period-picker';
import { AnimatedMoney, EmptyState, ErrorState, Eyebrow, PageHeading, Reveal, SectionTitle } from '@/components/app/primitives';
import { useMoney, useToday } from '@/hooks/use-app';
import { useRange, useSummary } from '@/hooks/use-ledger';
import {
  byCategory, byMerchant, byPaymentMethod, daily, monthly, percentChange, periodSummary, toCsv, topWithOther, type Slice,
} from '@/lib/analytics';
import { label as periodLabel, monthOf, previous, previousLabel, type Period } from '@/lib/period';
import { cn } from '@/lib/utils';
import { activityLink } from './home';

function Delta({ now, before, invert }: { now: number; before: number; invert?: boolean }) {
  const pct = percentChange(now, before);
  if (pct === null) return <span className="text-xs text-muted-foreground">no earlier data</span>;
  const up = pct > 0;
  const bad = invert ? !up : up;
  return (
    <span className={cn('num text-xs font-medium', Math.abs(pct) < 0.5 ? 'text-muted-foreground' : bad ? 'text-danger' : 'text-positive')}>
      {up ? '↑' : pct < 0 ? '↓' : ''} {Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 1 : 0)}%
    </span>
  );
}

function download(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

export default function ReportsView() {
  const today = useToday();
  const money = useMoney();
  const navigate = useNavigate();
  const [period, setPeriod] = useState<Period>(() => monthOf(today));
  const [compare, setCompare] = useState(true);
  const [mode, setMode] = useState<'daily' | 'cumulative'>('daily');
  const prev = previous(period);

  const summary = useSummary(period.from, period.to);
  const prevSummary = useSummary(prev.from, prev.to);
  const range = useRange(period.from, period.to);
  const prevRange = useRange(prev.from, prev.to, { enabled: compare });

  const items = range.data?.items ?? [];
  const isYear = period.kind === 'year';
  const series = useMemo(() => daily(items, period.from, period.to > today ? today : period.to), [items, period, today]);
  const months = useMemo(() => monthly(items, Number(period.from.slice(0, 4))), [items, period]);
  const cats = useMemo(() => byCategory(items), [items]);
  const merchants = useMemo(() => byMerchant(items), [items]);
  const methods = useMemo(() => byPaymentMethod(items), [items]);
  const prevName = previousLabel(period);
  const narrative = useMemo(() => periodSummary({ current: items, previous: prevRange.data?.items ?? [], previousName: prevName, fmt: (m) => money(m) }),
    [items, prevRange.data, prevName, money]);

  const s = summary.data;
  const p = prevSummary.data;
  const openCat = (c: Slice) => navigate(activityLink(period, c.key === 'none' || c.key === 'other' ? { type: 'expense' } : { category: c.key }));
  const askPrompt = `Explain my spending from ${period.from} to ${period.to} compared with the period before. What changed the most?`;
  const days = series.filter((d) => d.day <= today).length || 1;

  return (
    <div className="space-y-12">
      <PageHeading eyebrow="Reports" title={periodLabel(period)} sub="Where it came from, where it went, and how it compares.">
        <Button variant="outline" size="sm" className="rounded-full" disabled={!items.length}
          onClick={() => download(`expenses-${period.from}-to-${period.to}.csv`, `\ufeff${toCsv(items)}`, 'text/csv;charset=utf-8')}>
          <Download /> CSV
        </Button>
        <Button variant="outline" size="sm" className="rounded-full" onClick={() => window.print()}><FileDown /> PDF</Button>
      </PageHeading>

      <div className="no-print flex flex-wrap items-center justify-between gap-3">
        <PeriodPicker value={period} onChange={setPeriod} today={today} />
        <div className="flex items-center gap-2">
          <Switch id="cmp" checked={compare} onCheckedChange={setCompare} />
          <Label htmlFor="cmp" className="flex items-center gap-1.5 text-[13px] font-normal"><GitCompareArrows className="size-3.5" /> Compare with {prevName}</Label>
        </div>
      </div>

      {summary.error ? <ErrorState error={summary.error} onRetry={() => summary.refetch()} /> : (
        <section aria-label="Totals" className="grid grid-cols-2 gap-x-6 gap-y-8 border-y py-8 md:grid-cols-4">
          {[
            { label: 'Spent', now: s?.net_spending_minor, before: p?.net_spending_minor, invert: false },
            { label: 'Income', now: s?.income_total_minor, before: p?.income_total_minor, invert: true },
            { label: 'Net cash flow', now: s?.net_cash_flow_minor, before: p?.net_cash_flow_minor, invert: true },
            { label: 'Daily average', now: s ? Math.round(s.net_spending_minor / days) : undefined, before: undefined, invert: false },
          ].map((f, i) => (
            <Reveal key={f.label} delay={i * 0.04}>
              <Eyebrow>{f.label}</Eyebrow>
              {f.now === undefined ? <Skeleton className="mt-2 h-9 w-32" /> : (
                <p className={cn('mt-2.5 text-[28px] font-medium tracking-[-0.025em] md:text-[34px]', f.label === 'Net cash flow' && f.now < 0 && 'text-danger')}>
                  <AnimatedMoney value={f.now} format={(m) => money(m)} />
                </p>
              )}
              {compare && f.before !== undefined && f.now !== undefined && (
                <p className="mt-1 flex items-center gap-2"><Delta now={f.now} before={f.before} invert={f.invert} /><span className="num text-xs text-muted-foreground">vs {money(f.before)}</span></p>
              )}
            </Reveal>
          ))}
        </section>
      )}

      {narrative && (
        <Reveal as="section" aria-label="Summary" className="grid gap-6 md:grid-cols-[auto_1fr_auto] md:items-start">
          <span className="grid size-10 place-items-center rounded-full bg-lime text-[#17191c]"><Sparkles className="size-4" /></span>
          <p className="max-w-[34ch] font-display text-[28px] leading-[1.12] md:text-[38px]">{narrative}</p>
          <Button variant="outline" className="no-print rounded-full" onClick={() => navigate('/ask', { state: { prompt: askPrompt } })}>
            Ask AI about this <ArrowRight />
          </Button>
        </Reveal>
      )}

      {range.data?.truncated && <p className="text-xs text-muted-foreground">Charts use the first 2,000 entries in this period; totals above are complete.</p>}

      <Reveal as="section" className="min-w-0">
        <SectionTitle title={isYear ? 'Income vs spending by month' : 'Daily spending'}
          action={!isYear && <Segments size="sm" label="Chart type" value={mode} onChange={setMode} options={[{ value: 'daily', label: 'Daily' }, { value: 'cumulative', label: 'Running total' }]} />} />
        <div className="mt-5">
          {range.isLoading ? <Skeleton className="h-[300px] w-full rounded-lg" /> : range.error ? <ErrorState error={range.error} onRetry={() => range.refetch()} />
            : isYear ? <MonthlyChart data={months} height={300} /> : <TrendChart data={series} mode={mode} height={300} showIncome={false} />}
        </div>
        <div className="mt-3 flex gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><span className="size-2 rounded-[2px] bg-chart-1" /> Spending</span>
          {isYear && <span className="flex items-center gap-1.5"><span className="size-2 rounded-[2px] bg-chart-2" /> Income</span>}
        </div>
      </Reveal>

      {!range.isLoading && !items.length ? (
        <EmptyState title="Nothing in this period" body="Pick another period, or add entries to see the breakdowns." />
      ) : (
        <>
          <Reveal as="section" className="border-t pt-10">
            <SectionTitle title="Categories" />
            <div className="mt-6 grid items-center gap-10 md:grid-cols-[auto_1fr] md:gap-14">
              <div className="mx-auto"><Donut slices={topWithOther(cats, 5)} total={cats.reduce((a, c) => a + c.minor, 0)} size={232} onSelect={openCat} /></div>
              <div className="min-w-0"><BarList slices={cats} colored onSelect={openCat} max={10} /></div>
            </div>
          </Reveal>
          <Reveal as="section" className="border-t pt-10">
            <div className="grid gap-12 sm:grid-cols-2 lg:gap-16">
              <div className="min-w-0">
                <SectionTitle title="Top merchants" />
                <div className="mt-3">{merchants.length ? <BarList slices={merchants} max={6} /> : <p className="text-sm text-muted-foreground">No merchants recorded.</p>}</div>
              </div>
              <div className="min-w-0">
                <SectionTitle title="Payment methods" />
                <div className="mt-3">{methods.length ? <BarList slices={methods} max={6} /> : <p className="text-sm text-muted-foreground">No payment methods recorded.</p>}</div>
              </div>
            </div>
          </Reveal>
        </>
      )}

      <section className="lift no-print flex flex-col items-start justify-between gap-4 rounded-2xl border bg-card p-6 sm:flex-row sm:items-center">
        <div className="flex items-center gap-4">
          <span className="grid size-10 place-items-center rounded-full bg-secondary"><Target className="size-4" /></span>
          <div>
            <p className="font-medium">Budgets</p>
            <p className="text-sm text-muted-foreground">See this month against your limits, category by category.</p>
          </div>
        </div>
        <Button variant="outline" className="rounded-full" asChild><Link to="/budgets">Open budgets <ArrowRight /></Link></Button>
      </section>
    </div>
  );
}
