import { useQuery } from '@tanstack/react-query';
import { router } from 'expo-router';
import React from 'react';
import { RefreshControl, ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { transactions } from '../../src/api/endpoints';
import { useAuth } from '../../src/auth/AuthProvider';
import { qk, useDisplayPrefs } from '../../src/data';
import { monthRange, todayIn } from '../../src/format';
import { useSync } from '../../src/offline/SyncProvider';
import { TransactionRow } from '../../src/screens/TransactionRow';
import { Banner, Button, EmptyState, ErrorState, Loading, Money, Section, Text } from '../../src/ui/components';
import { radius, space, useColors } from '../../src/ui/theme';

export default function Home() {
  const c = useColors();
  const { profile, offlineSession } = useAuth();
  const { currency, format, timezone } = useDisplayPrefs();
  const { drafts, online } = useSync();
  const month = monthRange(todayIn(timezone));
  const summary = useQuery({ queryKey: qk.summary(month.from, month.to, currency), queryFn: () => transactions.summary(month.from, month.to, currency) });
  const recent = useQuery({ queryKey: qk.txns({ recent: true }), queryFn: () => transactions.list({}, null, 8) });
  const unsynced = drafts.filter((d) => d.state !== 'synced');
  const failed = drafts.filter((d) => d.state === 'failed').length;

  const refreshing = summary.isRefetching || recent.isRefetching;
  const s = summary.data;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: c.bg }} edges={[]}>
      <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: 120 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { void summary.refetch(); void recent.refetch(); }} />}>
        <Text muted>Hello{profile?.display_name ? `, ${profile.display_name}` : ''}</Text>
        {!online || offlineSession ? <Banner tone="warning" text="You're offline. New entries are saved on this device as drafts until they sync." /> : null}
        {unsynced.length ? (
          <Banner tone={failed ? 'danger' : 'info'}
            text={failed ? `${failed} draft(s) need your review before they can be saved.` : `${unsynced.length} draft(s) saved on this device, not yet in your ledger.`}
            action={<Button title="View" kind="ghost" onPress={() => router.push('/drafts')} />} />
        ) : null}

        <View style={{ backgroundColor: c.surface, borderRadius: radius.lg, padding: space.lg, marginTop: space.md }}>
          <Text v="label" muted>SPENT THIS MONTH</Text>
          {summary.isLoading ? <Loading /> : summary.error ? <ErrorState error={summary.error} onRetry={() => summary.refetch()} /> : s ? (
            <>
              <Money minor={s.net_spending_minor} currency={s.currency} format={format} v="display" />
              <View style={{ flexDirection: 'row', marginTop: space.md, justifyContent: 'space-between' }}>
                <View>
                  <Text v="small" muted>Income</Text>
                  <Money minor={s.income_total_minor} currency={s.currency} format={format} typeHint="income" />
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text v="small" muted>Net cash flow</Text>
                  <Money minor={s.net_cash_flow_minor} currency={s.currency} format={format} />
                </View>
              </View>
              {s.refund_total_minor ? <Text v="small" muted style={{ marginTop: space.sm }}>Refunds already subtracted from spending.</Text> : null}
            </>
          ) : null}
        </View>

        <Section title="Recent" action={<Button title="See all" kind="ghost" onPress={() => router.push('/activity')} />}>
          {recent.isLoading ? <Loading /> : recent.error ? <ErrorState error={recent.error} onRetry={() => recent.refetch()} />
            : recent.data?.items.length ? recent.data.items.map((t) => <TransactionRow key={t.id} t={t} format={format} />)
              : <EmptyState title="No entries yet" message="Add your first expense — it takes a few seconds." />}
        </Section>
      </ScrollView>
      <View style={{ position: 'absolute', left: space.lg, right: space.lg, bottom: space.lg }}>
        <Button title="+ Add entry" onPress={() => router.push('/transaction/new')} accessibilityHint="Opens the form to record an expense, income, transfer or refund" />
      </View>
    </SafeAreaView>
  );
}
