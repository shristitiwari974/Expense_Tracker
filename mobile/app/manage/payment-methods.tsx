import { useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { paymentMethods } from '../../src/api/endpoints';
import type { PaymentKind, PaymentMethod } from '../../src/api/types';
import { qk, useAccounts, usePaymentMethods } from '../../src/data';
import { errorMessage, PAYMENT_KIND_LABELS } from '../../src/format';
import { Banner, Button, Chip, Divider, EmptyState, ErrorState, Field, Loading, Picker, Row, Screen, Sheet, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

export default function PaymentMethods() {
  const qc = useQueryClient();
  const list = usePaymentMethods();
  const accs = useAccounts();
  const [editing, setEditing] = useState<{ pm: PaymentMethod | null; name: string; kind: PaymentKind; accountId: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: qk.paymentMethods });

  async function save() {
    if (!editing) return;
    if (!editing.name.trim()) return setErr('Enter a name.');
    setBusy(true);
    setErr(null);
    try {
      if (editing.pm) await paymentMethods.update(editing.pm.id, { name: editing.name.trim(), kind: editing.kind, account_id: editing.accountId, version: editing.pm.version });
      else await paymentMethods.create({ name: editing.name.trim(), kind: editing.kind, account_id: editing.accountId ?? undefined });
      await refresh();
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggle(pm: PaymentMethod) {
    setBusy(true);
    try {
      await (pm.is_active ? paymentMethods.deactivate(pm.id) : paymentMethods.reactivate(pm.id));
      await refresh();
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (list.isLoading) return <Loading />;
  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;
  const accName = (id: string | null) => accs.data?.find((a) => a.id === id)?.name;

  return (
    <Screen>
      <Text muted style={{ marginBottom: space.md }}>How you paid (UPI, card, cash…). This is separate from the account the money came from.</Text>
      {list.data?.length ? list.data.map((pm) => (
        <React.Fragment key={pm.id}>
          <Row title={pm.name} subtitle={[PAYMENT_KIND_LABELS[pm.kind], accName(pm.account_id)].filter(Boolean).join(' · ')}
            onPress={() => { setErr(null); setEditing({ pm, name: pm.name, kind: pm.kind, accountId: pm.account_id }); }}
            right={!pm.is_active ? <Chip label="Inactive" tone="warning" /> : <Text muted>›</Text>} />
          <Divider />
        </React.Fragment>
      )) : <EmptyState title="No payment methods" message="Optional. Add the ways you usually pay." />}
      <Button title="Add payment method" onPress={() => { setErr(null); setEditing({ pm: null, name: '', kind: 'upi', accountId: null }); }} style={{ marginTop: space.lg }} />

      <Sheet visible={!!editing} onClose={() => setEditing(null)} title={editing?.pm ? 'Edit payment method' : 'New payment method'}>
        {editing ? (
          <>
            {err ? <Banner text={err} tone="danger" /> : null}
            <Field label="Name" value={editing.name} onChangeText={(s) => setEditing({ ...editing, name: s })} maxLength={40} placeholder="e.g. GPay, HDFC credit card" />
            <Picker label="Kind" value={editing.kind} onChange={(v) => v && setEditing({ ...editing, kind: v })}
              options={Object.entries(PAYMENT_KIND_LABELS).map(([value, label]) => ({ value: value as PaymentKind, label }))} />
            <Picker label="Linked account (optional)" value={editing.accountId} allowNone placeholder="None"
              options={(accs.data ?? []).filter((a) => a.is_active).map((a) => ({ value: a.id, label: a.name }))}
              onChange={(v) => setEditing({ ...editing, accountId: v })} />
            <Button title="Save" onPress={save} loading={busy} />
            {editing.pm ? <Button title={editing.pm.is_active ? 'Deactivate' : 'Reactivate'} kind="ghost" style={{ marginTop: space.sm }} onPress={() => toggle(editing.pm!)} /> : null}
          </>
        ) : null}
      </Sheet>
    </Screen>
  );
}
