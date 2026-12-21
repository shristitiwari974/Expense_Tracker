import { useQueryClient } from '@tanstack/react-query';
import React, { useState } from 'react';
import { Switch, View } from 'react-native';
import { accounts } from '../../src/api/endpoints';
import type { Account, AccountType } from '../../src/api/types';
import { qk, useAccounts, useDisplayPrefs } from '../../src/data';
import { ACCOUNT_TYPE_LABELS, errorMessage } from '../../src/format';
import { CURRENCIES } from '../../src/money';
import { Banner, Button, Chip, Divider, EmptyState, ErrorState, Field, Loading, Picker, Row, Screen, Sheet, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

type Form = { name: string; type: AccountType; currency: string; institution: string; last4: string; isDefault: boolean };

export default function Accounts() {
  const qc = useQueryClient();
  const { currency } = useDisplayPrefs();
  const list = useAccounts();
  const [editing, setEditing] = useState<{ acc: Account | null; form: Form } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = (acc: Account | null) => {
    setErr(null);
    setEditing({ acc, form: acc
      ? { name: acc.name, type: acc.type, currency: acc.currency, institution: acc.institution_name ?? '', last4: acc.last4 ?? '', isDefault: acc.is_default }
      : { name: '', type: 'savings_bank', currency, institution: '', last4: '', isDefault: false } });
  };

  async function save() {
    if (!editing) return;
    const f = editing.form;
    if (!f.name.trim()) return setErr('Give the account a name.');
    if (f.last4 && !/^\d{4}$/.test(f.last4)) return setErr('Last 4 digits must be exactly 4 digits.');
    setBusy(true);
    setErr(null);
    const body: Record<string, unknown> = { name: f.name.trim(), type: f.type, currency: f.currency,
      institution_name: f.institution.trim() || null, last4: f.last4 || null };
    if (f.isDefault) body.is_default = true;
    try {
      if (editing.acc) await accounts.update(editing.acc.id, { ...body, version: editing.acc.version });
      else await accounts.create(body);
      await qc.invalidateQueries({ queryKey: qk.accounts });
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function toggleActive(acc: Account) {
    setBusy(true);
    try {
      await (acc.is_active ? accounts.deactivate(acc.id) : accounts.reactivate(acc.id));
      await qc.invalidateQueries({ queryKey: qk.accounts });
      setEditing(null);
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  if (list.isLoading) return <Loading />;
  if (list.error) return <ErrorState error={list.error} onRetry={() => list.refetch()} />;

  return (
    <Screen>
      <Text muted style={{ marginBottom: space.md }}>
        Accounts are labels for where money sits. Balances are not tracked from your bank — nothing is connected to it.
      </Text>
      {(list.data ?? []).length ? list.data!.map((a) => (
        <React.Fragment key={a.id}>
          <Row title={a.name} subtitle={`${ACCOUNT_TYPE_LABELS[a.type]}${a.last4 ? ` ··${a.last4}` : ''} · ${a.currency}`} onPress={() => open(a)}
            right={<View style={{ flexDirection: 'row' }}>
              {a.is_default ? <Chip label="Default" tone="info" /> : null}
              {!a.is_active ? <Chip label="Inactive" tone="warning" /> : null}
            </View>} />
          <Divider />
        </React.Fragment>
      )) : <EmptyState title="No accounts yet" message="Add the bank accounts, cards, wallets or cash you spend from." />}
      <Button title="Add account" onPress={() => open(null)} style={{ marginTop: space.lg }} />

      <Sheet visible={!!editing} onClose={() => setEditing(null)} title={editing?.acc ? 'Edit account' : 'New account'}>
        {editing ? (
          <>
            {err ? <Banner text={err} tone="danger" /> : null}
            <Field label="Name" value={editing.form.name} onChangeText={(s) => setEditing({ ...editing, form: { ...editing.form, name: s } })} maxLength={60} />
            <Picker label="Type" value={editing.form.type} onChange={(v) => v && setEditing({ ...editing, form: { ...editing.form, type: v } })}
              options={Object.entries(ACCOUNT_TYPE_LABELS).map(([value, label]) => ({ value: value as AccountType, label }))} />
            <Picker label="Currency" value={editing.form.currency} onChange={(v) => v && setEditing({ ...editing, form: { ...editing.form, currency: v } })}
              options={CURRENCIES.map((x) => ({ value: x, label: x }))} />
            <Field label="Bank / provider (optional)" value={editing.form.institution} maxLength={60}
              onChangeText={(s) => setEditing({ ...editing, form: { ...editing.form, institution: s } })} />
            <Field label="Last 4 digits (optional)" value={editing.form.last4} keyboardType="number-pad" maxLength={4}
              hint="Only the last four digits. Never enter a full card or account number."
              onChangeText={(s) => setEditing({ ...editing, form: { ...editing.form, last4: s.replace(/\D/g, '') } })} />
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: space.md }}>
              <Text>Default account</Text>
              <Switch accessibilityLabel="Default account" value={editing.form.isDefault} disabled={editing.acc?.is_default}
                onValueChange={(v) => setEditing({ ...editing, form: { ...editing.form, isDefault: v } })} />
            </View>
            <Button title="Save" onPress={save} loading={busy} />
            {editing.acc ? (
              <Button title={editing.acc.is_active ? 'Deactivate' : 'Reactivate'} kind="ghost" style={{ marginTop: space.sm }}
                onPress={() => toggleActive(editing.acc!)} accessibilityHint="Inactive accounts keep their history but can't be used for new entries" />
            ) : null}
          </>
        ) : null}
      </Sheet>
    </Screen>
  );
}
