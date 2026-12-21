import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { View } from 'react-native';
import { ApiError } from '../../src/api/client';
import { transactions } from '../../src/api/endpoints';
import { qk, useDisplayPrefs } from '../../src/data';
import { errorMessage, formatDate } from '../../src/format';
import { formatMinor } from '../../src/money';
import { subtitleFor, TransactionRow } from '../../src/screens/TransactionRow';
import { Banner, Button, Chip, ConfirmSheet, Divider, ErrorState, Loading, Money, Row, Screen, Section, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

const EVENT_LABEL: Record<string, string> = {
  created: 'Created', updated: 'Edited', deleted: 'Deleted', refund_linked: 'Refund linked', refund_unlinked: 'Refund unlinked',
  refund_changed: 'Linked refund changed',
};
/** Backend events are "<type>_created|_updated|_deleted" or "refund_linked|refund_unlinked|refund_changed". */
const ACTOR_LABEL: Record<string, string> = { user: 'you', ai_agent: 'AI assistant (for you)', system: 'the app' };

export function eventLabel(e: string): string {
  if (EVENT_LABEL[e]) return EVENT_LABEL[e];
  const suffix = e.slice(e.lastIndexOf('_') + 1);
  return EVENT_LABEL[suffix] ?? e;
}

export default function TransactionDetail() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const qc = useQueryClient();
  const { format, dateFormat } = useDisplayPrefs();
  const detail = useQuery({ queryKey: qk.txn(id), queryFn: () => transactions.get(id) });
  const [showHistory, setShowHistory] = useState(false);
  const audit = useQuery({ queryKey: qk.audit(id), queryFn: () => transactions.audit(id), enabled: showHistory });
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (detail.isLoading) return <Loading />;
  if (detail.error || !detail.data) return <ErrorState error={detail.error} onRetry={() => detail.refetch()} />;
  const { transaction: t, original_expense, linked_refunds, possible_duplicates } = detail.data;
  const liveRefunds = linked_refunds.filter((r) => !r.is_deleted);

  async function remove(withRefunds: boolean) {
    setBusy(true);
    setError(null);
    try {
      await transactions.remove(t.id, t.version, withRefunds);
      await qc.invalidateQueries();
      setConfirm(false);
      router.back();
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'version_conflict'
        ? 'This entry changed on another device. Reload and check it before deleting.' : errorMessage(e));
      setConfirm(false);
      void detail.refetch();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen>
      {error ? <Banner text={error} tone="danger" /> : null}
      <View style={{ alignItems: 'center', marginVertical: space.lg }}>
        <Text muted>{t.type[0].toUpperCase() + t.type.slice(1)}</Text>
        <Money minor={t.amount_minor} currency={t.currency} format={format} typeHint={t.type} v="display" />
        <Text v="heading" style={{ marginTop: space.sm, textAlign: 'center' }}>{t.display_title}</Text>
        <View style={{ flexDirection: 'row', marginTop: space.sm }}>
          {t.status === 'pending' ? <Chip label="Pending — not counted yet" tone="warning" /> : null}
          {t.source === 'offline_draft' ? <Chip label="Synced from offline draft" tone="info" /> : null}
          {t.source === 'recurring' ? <Chip label="From recurring rule" tone="info" /> : null}
        </View>
      </View>

      <Row title="Date" right={<Text>{formatDate(t.occurred_on_local, dateFormat)}</Text>} />
      <Divider />
      <Row title={t.type === 'transfer' ? 'Accounts' : 'Category · Account'} right={<Text muted numberOfLines={1}>{subtitleFor(t) || '—'}</Text>} />
      {t.merchant ? (<><Divider /><Row title="Merchant" right={<Text>{t.merchant}</Text>} /></>) : null}
      {t.payment_method ? (<><Divider /><Row title="Payment method" right={<Text>{t.payment_method.name}</Text>} /></>) : null}
      {t.tags.length ? (<><Divider /><Row title="Tags" right={<Text muted>{t.tags.map((x) => `#${x}`).join(' ')}</Text>} /></>) : null}
      {t.notes ? <Text muted style={{ marginTop: space.md }}>{t.notes}</Text> : null}

      {t.type === 'expense' ? (
        <Section title="Refunds">
          <Text v="small" muted>
            Refunded {formatMinor(t.refunded_minor, t.currency, format)} · refundable {formatMinor(t.refundable_minor, t.currency, format)}
          </Text>
          {liveRefunds.map((r) => <TransactionRow key={r.id} t={r} format={format} />)}
          {t.refundable_minor > 0 ? (
            <Button title="Record a refund" kind="secondary" style={{ marginTop: space.sm }}
              onPress={() => router.push({ pathname: '/transaction/new', params: { kind: 'refund', refundOf: t.id } })} />
          ) : null}
        </Section>
      ) : null}

      {original_expense ? (
        <Section title="Refund of">
          <TransactionRow t={original_expense} format={format} />
        </Section>
      ) : null}

      {possible_duplicates.length ? (
        <Section title="Possible duplicates">
          {possible_duplicates.map((d) => (
            <React.Fragment key={d.transaction.id}>
              <TransactionRow t={d.transaction} format={format} />
              <Text v="small" muted>{d.reasons.join(' · ')}</Text>
            </React.Fragment>
          ))}
        </Section>
      ) : null}

      <Button title="Edit" onPress={() => router.push(`/transaction/edit/${t.id}`)} style={{ marginTop: space.xl }} />
      <Button title={showHistory ? 'Hide change history' : 'Show change history'} kind="ghost" onPress={() => setShowHistory(!showHistory)} style={{ marginTop: space.sm }} />
      {showHistory ? (audit.isLoading ? <Loading /> : audit.error ? <ErrorState error={audit.error} /> : (
        <View>
          {(audit.data ?? []).map((a) => (
            <Row key={a.seq} title={`${eventLabel(a.event_type)}${a.changed_fields.length ? `: ${a.changed_fields.join(', ')}` : ''}`}
              subtitle={`${new Date(a.created_at).toLocaleString()} · by ${ACTOR_LABEL[a.actor_type] ?? a.actor_type}`} />
          ))}
        </View>
      )) : null}
      <Button title="Delete" kind="ghost" onPress={() => setConfirm(true)} style={{ marginTop: space.sm }} />

      <ConfirmSheet visible={confirm} title="Delete this entry?" confirmLabel="Delete" danger loading={busy}
        onCancel={() => setConfirm(false)} onConfirm={() => remove(liveRefunds.length > 0)}
        message="It will be removed from your totals and lists. Its change history is kept.">
        <TransactionRow t={t} format={format} />
        {liveRefunds.length ? (
          <Banner tone="warning" text={`${liveRefunds.length} linked refund(s) will be deleted with it, so refunds never point at a missing expense.`} />
        ) : null}
        {t.type === 'transfer' ? <Text v="small" muted>Both sides of the transfer are removed together.</Text> : null}
      </ConfirmSheet>
    </Screen>
  );
}
