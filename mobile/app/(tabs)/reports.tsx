import { useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { View } from 'react-native';
import { transactions } from '../../src/api/endpoints';
import { qk, useDisplayPrefs } from '../../src/data';
import { formatDate, monthRange, todayIn } from '../../src/format';
import { Button, Divider, ErrorState, Loading, Money, Row, Screen, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

/**
 * Period totals straight from the ledger's deterministic summary endpoint (Module 2).
 * Charts, budgets and analytics belong to the Reports & Analytics module and are not built here.
 */
export default function Reports() {
  const { currency, format, timezone, dateFormat } = useDisplayPrefs();
  const [offset, setOffset] = useState(0);
  const r = monthRange(todayIn(timezone), offset);
  const q = useQuery({ queryKey: qk.summary(r.from, r.to, currency), queryFn: () => transactions.summary(r.from, r.to, currency) });
  const s = q.data;

  return (
    <Screen>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Button title="‹ Prev" kind="ghost" onPress={() => setOffset(offset - 1)} />
        <Text v="heading">{formatDate(r.from, dateFormat)} – {formatDate(r.to, dateFormat)}</Text>
        <Button title="Next ›" kind="ghost" onPress={() => setOffset(offset + 1)} disabled={offset >= 0} />
      </View>
      {q.isLoading ? <Loading /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : s ? (
        <View style={{ marginTop: space.lg }}>
          <Row title="Expenses" right={<Money minor={s.expense_total_minor} currency={s.currency} format={format} />} />
          <Row title="Refunds" subtitle="Reduce spending; not income" right={<Money minor={s.refund_total_minor} currency={s.currency} format={format} typeHint="refund" />} />
          <Divider />
          <Row title="Net spending" right={<Money minor={s.net_spending_minor} currency={s.currency} format={format} v="heading" />} />
          <Row title="Income" right={<Money minor={s.income_total_minor} currency={s.currency} format={format} typeHint="income" />} />
          <Divider />
          <Row title="Net cash flow" right={<Money minor={s.net_cash_flow_minor} currency={s.currency} format={format} v="heading" />} />
          <Row title="Transfers" subtitle="Excluded from all totals" right={<Text>{s.transfer_count}</Text>} />
          <Text v="small" muted style={{ marginTop: space.md }}>{s.note} Only {s.currency} entries are included; pending and deleted entries are excluded.</Text>
          <Text v="small" muted style={{ marginTop: space.md }}>Charts and budgets arrive with the Reports & Analytics module.</Text>
        </View>
      ) : null}
    </Screen>
  );
}
