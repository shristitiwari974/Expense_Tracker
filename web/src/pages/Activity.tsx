import { useInfiniteQuery } from '@tanstack/react-query';
import { Fragment, useEffect, useMemo, useState } from 'react';
import { transactions, type TxnFilters } from '../api/endpoints';
import { qk, useAccounts, useCategories, useDisplayPrefs } from '../data';
import { dayLabel, todayIn } from '../format';
import { Button, ButtonLink, Chip, EmptyState, ErrorState, Field, Loading, Modal, PageHead, Select } from '../ui/components';
import { TransactionRow } from '../ui/TransactionRow';

const TYPES = ['expense', 'income', 'refund', 'transfer'] as const;
type Adv = { category: string | null; account: string | null; from: string; to: string; min: string; max: string; sort: NonNullable<TxnFilters['sort']> };
const EMPTY_ADV: Adv = { category: null, account: null, from: '', to: '', min: '', max: '', sort: 'date_desc' };

function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const h = setTimeout(() => setV(value), ms);
    return () => clearTimeout(h);
  }, [value, ms]);
  return v;
}

export default function Activity() {
  const { format, dateFormat, timezone } = useDisplayPrefs();
  const [q, setQ] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [adv, setAdv] = useState<Adv>(EMPTY_ADV);
  const debouncedQ = useDebounced(q.trim());
  const cats = useCategories();
  const accs = useAccounts();

  const filters: TxnFilters = useMemo(() => ({
    q: debouncedQ || undefined, type: types.length ? types : undefined,
    category_id: adv.category ? [adv.category] : undefined, account_id: adv.account ? [adv.account] : undefined,
    date_from: adv.from || undefined, date_to: adv.to || undefined, min_amount: adv.min || undefined, max_amount: adv.max || undefined,
    sort: adv.sort,
  }), [debouncedQ, types, adv]);

  const list = useInfiniteQuery({
    queryKey: qk.txns(filters),
    queryFn: ({ pageParam }) => transactions.list(filters, pageParam, 30),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
  });

  const today = todayIn(timezone);
  const byDate = adv.sort === 'date_desc' || adv.sort === 'date_asc';
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const activeAdv = [adv.category, adv.account, adv.from, adv.to, adv.min, adv.max].filter(Boolean).length + (adv.sort !== 'date_desc' ? 1 : 0);
  const filtering = !!(debouncedQ || types.length || activeAdv);
  const toggle = (t: string) => setTypes(types.includes(t) ? types.filter((x) => x !== t) : [...types, t]);

  return (
    <div className="page">
      <PageHead title="Activity"><ButtonLink to="/transactions/new">+ Add entry</ButtonLink></PageHead>
      <Field label="Search" value={q} onChange={setQ} placeholder="Title, merchant, notes, tags" />
      <div className="chips">
        {TYPES.map((t) => <Chip key={t} label={t[0].toUpperCase() + t.slice(1)} selected={types.includes(t)} onClick={() => toggle(t)} />)}
        <Chip label={activeAdv ? `Filters (${activeAdv})` : 'Filters'} selected={!!activeAdv} onClick={() => setFiltersOpen(true)} />
      </div>

      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : items.length ? (
        <>
          {items.map((t, i) => (
            <Fragment key={t.id}>
              {byDate && (i === 0 || items[i - 1].occurred_on_local !== t.occurred_on_local)
                ? <div className="label day-header">{dayLabel(t.occurred_on_local, today, dateFormat)}</div> : null}
              <TransactionRow t={t} format={format} />
            </Fragment>
          ))}
          {list.hasNextPage ? (
            <div className="center">
              <Button kind="secondary" loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>Load more</Button>
            </div>
          ) : null}
        </>
      ) : <EmptyState title={filtering ? 'No matches' : 'No entries yet'} message={filtering ? 'Try a different search or clear filters.' : undefined} />}

      <Modal open={filtersOpen} title="Filters" onClose={() => setFiltersOpen(false)}>
        <Select label="Category" value={adv.category} allowNone placeholder="Any category"
          options={(cats.data ?? []).map((x) => ({ value: x.id, label: `${x.name} (${x.kind})` }))} onChange={(v) => setAdv({ ...adv, category: v })} />
        <Select label="Account" value={adv.account} allowNone placeholder="Any account"
          options={(accs.data ?? []).map((a) => ({ value: a.id, label: a.name }))} onChange={(v) => setAdv({ ...adv, account: v })} />
        <div className="grid-2">
          <Field label="From date" type="date" value={adv.from} onChange={(s) => setAdv({ ...adv, from: s })} />
          <Field label="To date" type="date" value={adv.to} onChange={(s) => setAdv({ ...adv, to: s })} />
        </div>
        <div className="grid-2">
          <Field label="Min amount" value={adv.min} onChange={(s) => setAdv({ ...adv, min: s })} inputMode="decimal" />
          <Field label="Max amount" value={adv.max} onChange={(s) => setAdv({ ...adv, max: s })} inputMode="decimal" />
        </div>
        <Select label="Sort" value={adv.sort} onChange={(v) => setAdv({ ...adv, sort: v ?? 'date_desc' })}
          options={[{ value: 'date_desc', label: 'Newest first' }, { value: 'date_asc', label: 'Oldest first' },
            { value: 'amount_desc', label: 'Largest amount' }, { value: 'amount_asc', label: 'Smallest amount' }]} />
        <div className="modal-actions">
          <Button kind="secondary" onClick={() => setAdv(EMPTY_ADV)}>Clear filters</Button>
          <Button onClick={() => setFiltersOpen(false)}>Done</Button>
        </div>
      </Modal>
    </div>
  );
}
