import { useEffect, useMemo, useRef, useState } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowDownUp, Loader2, Search, SlidersHorizontal, X } from 'lucide-react';
import { transactions, type TxnFilters } from '@/api/endpoints';
import type { Transaction } from '@/api/types';
import { useAuth } from '@/auth/AuthProvider';
import { useCategories, useDisplayPrefs, usePaymentMethods } from '@/data';
import { formatDate } from '@/format';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Segments } from '@/components/app/overlay';
import { EmptyState, ErrorState, PageHeading, RowsSkeleton } from '@/components/app/primitives';
import { TransactionRow } from '@/components/app/transaction-row';
import { useMoney, useOverlay, useToday } from '@/hooks/use-app';
import { dayGroup, totals, weekdayShort } from '@/lib/analytics';
import { label as periodLabel } from '@/lib/period';
import { cn } from '@/lib/utils';

type Sort = NonNullable<TxnFilters['sort']>;
const SORTS: { value: Sort; label: string }[] = [
  { value: 'date_desc', label: 'Newest first' }, { value: 'date_asc', label: 'Oldest first' },
  { value: 'amount_desc', label: 'Largest amount' }, { value: 'amount_asc', label: 'Smallest amount' },
];

function useDebounced<T>(v: T, ms = 300): T {
  const [d, setD] = useState(v);
  useEffect(() => {
    const t = window.setTimeout(() => setD(v), ms);
    return () => window.clearTimeout(t);
  }, [v, ms]);
  return d;
}

export default function ActivityView() {
  const [params, setParams] = useSearchParams();
  const { open } = useOverlay();
  const today = useToday();
  const money = useMoney();
  const { dateFormat } = useDisplayPrefs();
  const weekStart = useAuth().prefs?.week_start === 'sunday' ? 'sunday' : 'monday';
  const searchRef = useRef<HTMLInputElement>(null);

  const type = (params.get('type') ?? 'all') as 'all' | 'expense' | 'income' | 'transfer';
  const from = params.get('from') ?? '';
  const to = params.get('to') ?? '';
  const catIds = params.getAll('category');
  const pmIds = params.getAll('pm');
  const sort = (params.get('sort') ?? 'date_desc') as Sort;
  const [q, setQ] = useState(params.get('q') ?? '');
  const dq = useDebounced(q.trim());

  const update = (fn: (p: URLSearchParams) => void) => setParams((p) => {
    const n = new URLSearchParams(p);
    n.delete('focus');
    fn(n);
    return n;
  }, { replace: true });

  useEffect(() => {
    update((n) => (dq ? n.set('q', dq) : n.delete('q')));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dq]);
  useEffect(() => {
    if (params.get('focus') === 'search') searchRef.current?.focus();
  }, [params]);

  const cats = useCategories();
  const pms = usePaymentMethods();
  const filters: TxnFilters = useMemo(() => ({
    q: dq || undefined,
    type: type === 'all' ? undefined : type === 'income' ? ['income', 'refund'] : [type],
    category_id: catIds.length ? catIds : undefined,
    payment_method_id: pmIds.length ? pmIds : undefined,
    date_from: from || undefined, date_to: to || undefined, sort,
  }), [dq, type, catIds.join(), pmIds.join(), from, to, sort]); // eslint-disable-line react-hooks/exhaustive-deps

  const list = useInfiniteQuery({
    queryKey: ['transactions', 'activity', filters],
    queryFn: ({ pageParam }) => transactions.list(filters, pageParam, 40),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
  });
  const items = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data]);

  // Infinite scroll, with the button as a fallback.
  const sentinel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = sentinel.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => {
      if (e.isIntersecting && list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage();
    }, { rootMargin: '400px' });
    io.observe(el);
    return () => io.disconnect();
  }, [list]);

  const byDate = sort.startsWith('date');
  const groups = useMemo(() => {
    if (!byDate) return [{ key: 'all', title: '', items }];
    const out: { key: string; title: string; items: Transaction[] }[] = [];
    for (const t of items) {
      const g = dayGroup(t.occurred_on_local, today, weekStart);
      const last = out[out.length - 1];
      if (last?.key === g) last.items.push(t);
      else out.push({ key: g, title: g, items: [t] });
    }
    return out;
  }, [items, byDate, today, weekStart]);

  const loaded = totals(items);
  const activeFilters = catIds.length + pmIds.length + (from || to ? 1 : 0);
  const clearAll = () => {
    setQ('');
    setParams(new URLSearchParams(), { replace: true });
  };
  const toggle = (key: string, id: string) => update((n) => {
    const cur = n.getAll(key);
    n.delete(key);
    for (const x of cur.includes(id) ? cur.filter((c) => c !== id) : [...cur, id]) n.append(key, x);
  });

  return (
    <div className="space-y-7">
      <PageHeading eyebrow="Activity" title="Every entry, accounted for." sub={from && to ? periodLabel({ kind: 'custom', from, to }) : 'All your income, spending and transfers.'} />

      <div className="sticky top-14 z-20 -mx-4 space-y-3 bg-background/85 px-4 py-3 backdrop-blur-xl md:top-16 md:-mx-8 md:px-8">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-0">
            <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef} type="search" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search transactions"
              placeholder="Search title, merchant, notes…" className="h-10 rounded-full bg-card pl-10"
            />
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" className="h-10 rounded-full bg-card">
                <SlidersHorizontal /><span className="hidden sm:inline">Filters</span>{activeFilters ? <span className="num rounded-full bg-foreground px-1.5 text-[11px] text-background">{activeFilters}</span> : null}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-[60vh] w-64 overflow-y-auto">
              <DropdownMenuLabel>Category</DropdownMenuLabel>
              {(cats.data ?? []).filter((c) => !c.is_archived).map((c) => (
                <DropdownMenuCheckboxItem key={c.id} checked={catIds.includes(c.id)} onSelect={(e) => e.preventDefault()} onCheckedChange={() => toggle('category', c.id)}>
                  {c.name} <span className="ml-auto text-[10px] text-muted-foreground">{c.kind}</span>
                </DropdownMenuCheckboxItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Payment method</DropdownMenuLabel>
              {(pms.data ?? []).map((p) => (
                <DropdownMenuCheckboxItem key={p.id} checked={pmIds.includes(p.id)} onSelect={(e) => e.preventDefault()} onCheckedChange={() => toggle('pm', p.id)}>
                  {p.name}
                </DropdownMenuCheckboxItem>
              ))}
              {!(pms.data ?? []).length && <p className="px-2 py-1.5 text-xs text-muted-foreground">None set up</p>}
            </DropdownMenuContent>
          </DropdownMenu>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="outline" size="icon" className="size-10 rounded-full bg-card" aria-label={`Sort: ${SORTS.find((s) => s.value === sort)?.label}`}>
                <ArrowDownUp />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel>Sort by</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={sort} onValueChange={(v) => update((n) => (v === 'date_desc' ? n.delete('sort') : n.set('sort', v)))}>
                {SORTS.map((s) => <DropdownMenuRadioItem key={s.value} value={s.value}>{s.label}</DropdownMenuRadioItem>)}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <div className="scrollbar-none -mx-4 flex items-center gap-2 overflow-x-auto px-4 md:mx-0 md:px-0">
          <Segments
            size="sm" label="Type" value={type} className="shrink-0"
            onChange={(v) => update((n) => (v === 'all' ? n.delete('type') : n.set('type', v)))}
            options={[{ value: 'all', label: 'All' }, { value: 'expense', label: 'Expenses' }, { value: 'income', label: 'Income' }, { value: 'transfer', label: 'Transfers' }]}
          />
          <div className="flex shrink-0 items-center gap-1.5">
            <Input type="date" aria-label="From date" value={from} max={to || undefined} onChange={(e) => update((n) => (e.target.value ? n.set('from', e.target.value) : n.delete('from')))} className="h-8 w-[138px] rounded-full bg-card text-xs" />
            <span className="text-xs text-muted-foreground">to</span>
            <Input type="date" aria-label="To date" value={to} min={from || undefined} onChange={(e) => update((n) => (e.target.value ? n.set('to', e.target.value) : n.delete('to')))} className="h-8 w-[138px] rounded-full bg-card text-xs" />
          </div>
          {[...catIds.map((id) => ({ key: 'category', id, name: cats.data?.find((c) => c.id === id)?.name ?? 'Category' })),
            ...pmIds.map((id) => ({ key: 'pm', id, name: pms.data?.find((p) => p.id === id)?.name ?? 'Payment method' }))].map((f) => (
            <button key={f.key + f.id} type="button" onClick={() => toggle(f.key, f.id)} className="inline-flex h-8 shrink-0 items-center gap-1 rounded-full bg-foreground px-3 text-xs text-background" aria-label={`Remove filter ${f.name}`}>
              {f.name} <X className="size-3" />
            </button>
          ))}
          {(activeFilters > 0 || q || type !== 'all') && (
            <Button variant="ghost" size="sm" className="shrink-0 rounded-full" onClick={clearAll}>Clear</Button>
          )}
        </div>
      </div>

      {items.length > 0 && (
        <p className="num text-[13px] text-muted-foreground" aria-live="polite">
          {items.length}{list.hasNextPage ? '+' : ''} entries · {money(loaded.expense)} out · {money(loaded.income + loaded.refund)} in
          {list.hasNextPage ? ' (loaded so far)' : ''}
        </p>
      )}

      {list.isLoading ? <RowsSkeleton rows={8} /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : items.length === 0 ? (
        <EmptyState
          icon={Search} title={q || activeFilters || type !== 'all' ? 'No matches' : 'Nothing here yet'}
          body={q || activeFilters || type !== 'all' ? 'Try a different search or fewer filters.' : 'Entries you add, or the assistant adds for you, show up here.'}
          action={q || activeFilters || type !== 'all' ? <Button variant="outline" onClick={clearAll}>Clear filters</Button> : <Button onClick={() => open('new', 'expense')}>Add entry</Button>}
        />
      ) : (
        <div className="space-y-8">
          <AnimatePresence initial={false}>
            {groups.map((g) => {
              const dayTotal = totals(g.items);
              return (
                <motion.section key={g.key} layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} aria-label={g.title || 'Results'}>
                  {g.title && (
                    <header className="flex items-baseline justify-between border-b pb-2">
                      <h2 className="text-[13px] font-medium">
                        {/^\d{4}-/.test(g.title) ? <>{weekdayShort(g.title)}, {formatDate(g.title, dateFormat)}</> : g.title}
                      </h2>
                      {dayTotal.expense > 0 && <span className="num text-xs text-muted-foreground">{money(dayTotal.expense)} spent</span>}
                    </header>
                  )}
                  <div className={cn('divide-y', g.title && 'mt-1')}>
                    {g.items.map((t) => <TransactionRow key={t.id} t={t} onOpen={(x) => open('txn', x.id)} showDate={!byDate || g.title === 'Earlier this week'} />)}
                  </div>
                </motion.section>
              );
            })}
          </AnimatePresence>
          <div ref={sentinel} />
          {list.hasNextPage && (
            <div className="flex justify-center">
              <Button variant="outline" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
                {list.isFetchingNextPage && <Loader2 className="animate-spin" />} Load more
              </Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
