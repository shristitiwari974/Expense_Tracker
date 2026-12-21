import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../src/api/client';
import { transactions } from '../../src/api/endpoints';
import type { Duplicate, Transaction } from '../../src/api/types';
import { qk, useAccounts, useDisplayPrefs } from '../../src/data';
import { errorMessage, todayIn } from '../../src/format';
import { buildPayload, clean, type EntryForm, type EntryKind } from '../../src/forms';
import { formatMinor } from '../../src/money';
import { useSync } from '../../src/offline/SyncProvider';
import { EntryFormView } from '../../src/screens/EntryFormView';
import { TransactionRow } from '../../src/screens/TransactionRow';
import { Banner, Button, Loading, Screen, Sheet, Text } from '../../src/ui/components';
import { space } from '../../src/ui/theme';

function nowTime(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export default function NewEntry() {
  const params = useLocalSearchParams<{ kind?: EntryKind; refundOf?: string }>();
  const qc = useQueryClient();
  const { currency, timezone, format } = useDisplayPrefs();
  const { submitOrQueue } = useSync();
  const accs = useAccounts();
  const original = useQuery({ queryKey: qk.txn(params.refundOf ?? ''), queryFn: () => transactions.get(params.refundOf!), enabled: !!params.refundOf });

  const [form, setForm] = useState<EntryForm>({
    kind: params.kind ?? 'expense', amount: '', currency, title: '', merchant: '', categoryId: null, accountId: null,
    toAccountId: null, paymentMethodId: null, refundOfId: params.refundOf ?? null, date: todayIn(timezone), time: nowTime(),
    notes: '', tags: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dups, setDups] = useState<{ saved: Transaction; list: Duplicate[] } | null>(null);
  const submitting = useRef(false); // guards double-taps before React re-renders the disabled button
  const defaultsApplied = useRef(false);

  // Sensible defaults: the default account; for a linked refund, the original's currency/account/merchant.
  useEffect(() => {
    if (defaultsApplied.current || !accs.data) return;
    if (params.refundOf && !original.data) return;
    defaultsApplied.current = true;
    const o = original.data?.transaction;
    const def = accs.data.find((a) => a.is_default && a.is_active);
    setForm((f) => ({
      ...f,
      accountId: o?.account?.id ?? def?.id ?? null,
      currency: o?.currency ?? f.currency,
      merchant: o?.merchant ?? f.merchant,
      title: o ? `Refund: ${o.display_title}`.slice(0, 120) : f.title,
    }));
  }, [accs.data, original.data, params.refundOf]);

  const o = original.data?.transaction;
  const refundContext = o ? `Refund of “${o.display_title}”. Up to ${formatMinor(o.refundable_minor, o.currency, format)} can still be refunded.` : null;

  async function submit() {
    if (submitting.current) return;
    const built = buildPayload(form);
    if (!built.ok) {
      setErrors(built.errors);
      return;
    }
    setErrors({});
    setBanner(null);
    submitting.current = true;
    setBusy(true);
    try {
      const out = await submitOrQueue(built.draftKind, clean(built.payload));
      if (out.status === 'queued') {
        router.replace({ pathname: '/drafts', params: { justQueued: '1' } });
        return;
      }
      await qc.invalidateQueries();
      if (out.result.possible_duplicates.length && !out.result.idempotent_replay) {
        setDups({ saved: out.result.transaction, list: out.result.possible_duplicates });
        return;
      }
      router.back();
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        const fe = e.fieldErrors();
        const map: Record<string, string> = {};
        for (const [k, v] of Object.entries(fe)) map[k === 'from_account_id' ? 'accountId' : k === 'to_account_id' ? 'toAccountId' : k] = v[0];
        setErrors(map);
      }
      setBanner(errorMessage(e));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (params.refundOf && original.isLoading) return <Loading />;

  return (
    <Screen>
      {banner ? <Banner text={banner} tone="danger" /> : null}
      <EntryFormView form={form} setForm={setForm} errors={errors} onSubmit={submit} submitting={busy}
        submitLabel={form.kind === 'transfer' ? 'Save transfer' : form.kind === 'refund' ? 'Save refund' : `Save ${form.kind}`}
        lockKind={!!params.refundOf} refundContext={refundContext} />

      <Sheet visible={!!dups} onClose={() => router.back()} title="Saved — possible duplicate">
        <Text muted style={{ marginBottom: space.md }}>Your entry was saved. It looks similar to:</Text>
        {dups?.list.map((d) => (
          <React.Fragment key={d.transaction.id}>
            <TransactionRow t={d.transaction} format={format} />
            <Text v="small" muted style={{ marginBottom: space.sm }}>{d.reasons.join(' · ')}</Text>
          </React.Fragment>
        ))}
        <Button title="Keep both" onPress={() => router.back()} style={{ marginTop: space.md }} />
        <Button title="Review the new entry" kind="secondary" style={{ marginTop: space.sm }}
          onPress={() => dups && router.replace(`/transaction/${dups.saved.id}`)} />
      </Sheet>
    </Screen>
  );
}
