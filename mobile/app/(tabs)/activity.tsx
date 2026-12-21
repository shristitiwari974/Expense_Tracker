import { useInfiniteQuery } from '@tanstack/react-query';
import React, { useMemo, useState } from 'react';
import { FlatList, RefreshControl, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { transactions, type TxnFilters } from '../../src/api/endpoints';
import type { Transaction } from '../../src/api/types';
import { qk, useAccounts, useCategories, useDisplayPrefs } from '../../src/data';
import { dayLabel, todayIn } from '../../src/format';
import { TransactionRow } from '../../src/screens/TransactionRow';
import { Button, Chip, EmptyState, ErrorState, Field, Loading, Picker, Sheet, Text } from '../../src/ui/components';
import { space, useColors } from '../../src/ui/theme';

const TYPES = ['expense', 'income', 'refund', 'transfer'] as const;
type Item = { kind: 'header'; label: string; key: string } | { kind: 'txn'; t: Transaction; key: string };

export function useDebounced<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  React.useEffect(() => {
    const h = setTimeout(() => setV(value), ms);
    return () => clearTimeout(h);
  }, [value, ms]);
  return v;
}

export default function Activity() {
  const c = useColors();
  const { format, dateFormat, timezone } = useDisplayPrefs();
  const [q, setQ] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [adv, setAdv] = useState<{ category?: string | null; account?: string | null; from: string; to: string; min: string; max: string; sort: TxnFilters['sort'] }>(
    { from: '', to: '', min: '', max: '', sort: 'date_desc' });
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
  const items: Item[] = useMemo(() => {
    const out: Item[] = [];
    let last = '';
    const byDate = adv.sort === 'date_desc' || adv.sort === 'date_asc';
    for (const page of list.data?.pages ?? []) {
      for (const t of page.items) {
        if (byDate && t.occurred_on_local !== last) {
          last = t.occurred_on_local;
          out.push({ kind: 'header', label: dayLabel(last, today, dateFormat), key: `h-${last}` });
        }
        out.push({ kind: 'txn', t, key: t.id });
      }
    }
    return out;
  }, [list.data, today, dateFormat, adv.sort]);

  const activeAdv = [adv.category, adv.account, adv.from, adv.to, adv.min, adv.max].filter(Boolean).length + (adv.sort !== 'date_desc' ? 1 : 0);
  const toggle = (t: string) => setTypes(types.includes(t) ? types.filter((x) => x !== t) : [...types, t]);

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={[]}>
      <View style={{ paddingHorizontal: space.lg, paddingTop: space.md }}>
        <Field label="Search" value={q} onChangeText={setQ} placeholder="Title, merchant, notes, tags" autoCorrect={false} returnKeyType="search" />
        <ScrollView horizontal showsHorizontalScrollIndicator={false}>
          {TYPES.map((t) => <Chip key={t} label={t[0].toUpperCase() + t.slice(1)} selected={types.includes(t)} onPress={() => toggle(t)} />)}
          <Chip label={activeAdv ? `Filters (${activeAdv})` : 'Filters'} selected={!!activeAdv} onPress={() => setFiltersOpen(true)} />
        </ScrollView>
      </View>
      {list.isLoading ? <Loading /> : list.error ? <ErrorState error={list.error} onRetry={() => list.refetch()} /> : (
        <FlatList
          data={items}
          keyExtractor={(i) => i.key}
          contentContainerStyle={{ paddingHorizontal: space.lg, paddingBottom: space.xxl }}
          refreshControl={<RefreshControl refreshing={list.isRefetching && !list.isFetchingNextPage} onRefresh={() => { void list.refetch(); }} />}
          renderItem={({ item }) => item.kind === 'header'
            ? <Text v="label" muted accessibilityRole="header" style={{ marginTop: space.lg, marginBottom: space.xs }}>{item.label}</Text>
            : <TransactionRow t={item.t} format={format} />}
          onEndReachedThreshold={0.5}
          onEndReached={() => { if (list.hasNextPage && !list.isFetchingNextPage) void list.fetchNextPage(); }}
          ListFooterComponent={list.isFetchingNextPage ? <Loading label="Loading more" /> : undefined}
          ListEmptyComponent={<EmptyState title={debouncedQ || types.length || activeAdv ? 'No matches' : 'No entries yet'}
            message={debouncedQ || types.length || activeAdv ? 'Try a different search or clear filters.' : undefined} />}
        />
      )}

      <Sheet visible={filtersOpen} onClose={() => setFiltersOpen(false)} title="Filters">
        <Picker label="Category" value={adv.category ?? null} allowNone placeholder="Any category"
          options={(cats.data ?? []).map((x) => ({ value: x.id, label: x.name, hint: x.kind }))} onChange={(v) => setAdv({ ...adv, category: v })} />
        <Picker label="Account" value={adv.account ?? null} allowNone placeholder="Any account"
          options={(accs.data ?? []).map((a) => ({ value: a.id, label: a.name }))} onChange={(v) => setAdv({ ...adv, account: v })} />
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <View style={{ flex: 1 }}><Field label="From date" value={adv.from} onChangeText={(s) => setAdv({ ...adv, from: s })} placeholder="YYYY-MM-DD" /></View>
          <View style={{ flex: 1 }}><Field label="To date" value={adv.to} onChangeText={(s) => setAdv({ ...adv, to: s })} placeholder="YYYY-MM-DD" /></View>
        </View>
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <View style={{ flex: 1 }}><Field label="Min amount" value={adv.min} onChangeText={(s) => setAdv({ ...adv, min: s })} keyboardType="decimal-pad" /></View>
          <View style={{ flex: 1 }}><Field label="Max amount" value={adv.max} onChangeText={(s) => setAdv({ ...adv, max: s })} keyboardType="decimal-pad" /></View>
        </View>
        <Picker label="Sort" value={adv.sort ?? 'date_desc'} onChange={(v) => setAdv({ ...adv, sort: (v ?? 'date_desc') as TxnFilters['sort'] })}
          options={[{ value: 'date_desc', label: 'Newest first' }, { value: 'date_asc', label: 'Oldest first' },
            { value: 'amount_desc', label: 'Largest amount' }, { value: 'amount_asc', label: 'Smallest amount' }]} />
        <Button title="Clear filters" kind="secondary" onPress={() => setAdv({ from: '', to: '', min: '', max: '', sort: 'date_desc' })} />
      </Sheet>
    </SafeAreaView>
  );
}
