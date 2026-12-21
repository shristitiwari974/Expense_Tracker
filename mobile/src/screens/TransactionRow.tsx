import { router } from 'expo-router';
import React from 'react';
import { View } from 'react-native';
import type { Transaction } from '../api/types';
import { formatMinor, type NumberFormat } from '../money';
import { Chip, Money, Row, Text } from '../ui/components';
import { radius, useColors } from '../ui/theme';

const TYPE_LABEL: Record<string, string> = { expense: 'Expense', income: 'Income', refund: 'Refund', transfer: 'Transfer' };

export function subtitleFor(t: Transaction): string {
  if (t.type === 'transfer') return `${t.account?.name ?? '?'} → ${t.counter_account?.name ?? '?'}`;
  return [t.category?.name ?? TYPE_LABEL[t.type], t.account?.name].filter(Boolean).join(' · ');
}

export function TransactionRow({ t, format }: { t: Transaction; format: NumberFormat }) {
  const c = useColors();
  const tone = t.type === 'transfer' ? c.transfer : t.type === 'expense' ? c.expense : c.income;
  const a11y = `${TYPE_LABEL[t.type]}, ${t.display_title}, ${formatMinor(t.amount_minor, t.currency, format)}` +
    `${t.status === 'pending' ? ', pending' : ''}`;
  return (
    <Row title={t.display_title} subtitle={subtitleFor(t)} accessibilityLabel={a11y}
      onPress={() => router.push(`/transaction/${t.id}`)}
      left={<View style={{ width: 36, height: 36, borderRadius: radius.pill, backgroundColor: c.surface, alignItems: 'center', justifyContent: 'center' }}>
        <Text v="label" color={tone}>{t.type === 'transfer' ? '⇄' : t.type === 'expense' ? '↑' : '↓'}</Text>
      </View>}
      right={<View style={{ alignItems: 'flex-end' }}>
        <Money minor={t.amount_minor} currency={t.currency} format={format} typeHint={t.type} signed />
        {t.status === 'pending' ? <Chip label="Pending" tone="warning" /> : null}
        {t.type === 'expense' && t.refunded_minor > 0 ? <Text v="small" muted>refunded {formatMinor(t.refunded_minor, t.currency, format)}</Text> : null}
      </View>} />
  );
}
