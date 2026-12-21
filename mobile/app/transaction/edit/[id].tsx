import { useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../src/api/client';
import { transactions } from '../../../src/api/endpoints';
import type { Transaction } from '../../../src/api/types';
import { qk } from '../../../src/data';
import { errorMessage } from '../../../src/format';
import { buildPayload, diffPatch, type EntryForm } from '../../../src/forms';
import { minorToInput } from '../../../src/money';
import { EntryFormView } from '../../../src/screens/EntryFormView';
import { Banner, Button, ErrorState, Loading, Screen } from '../../../src/ui/components';

const pad = (n: number) => String(n).padStart(2, '0');

export function formFromTransaction(t: Transaction): EntryForm {
  const d = new Date(t.occurred_at); // device-local wall clock, matching localDateTimeToIso on the way back
  return {
    kind: t.type, amount: minorToInput(t.amount_minor, t.currency), currency: t.currency, title: t.title ?? '',
    merchant: t.merchant ?? '', categoryId: t.category?.id ?? null, accountId: t.account?.id ?? null,
    toAccountId: t.counter_account?.id ?? null, paymentMethodId: t.payment_method?.id ?? null, refundOfId: t.refund_of_id,
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    notes: t.notes ?? '', tags: t.tags.join(', '),
  };
}

export default function EditEntry() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const qc = useQueryClient();
  const detail = useQuery({ queryKey: qk.txn(id), queryFn: () => transactions.get(id) });
  const [form, setForm] = useState<EntryForm | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<{ text: string; conflict?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const t = detail.data?.transaction;

  useEffect(() => {
    if (t && !form) setForm(formFromTransaction(t));
  }, [t, form]);

  if (detail.isLoading || (t && !form)) return <Loading />;
  if (detail.error || !t || !form) return <ErrorState error={detail.error} onRetry={() => detail.refetch()} />;

  async function save() {
    if (busyRef.current || !t || !form) return;
    const before = buildPayload(formFromTransaction(t));
    const after = buildPayload(form);
    if (!after.ok) {
      setErrors(after.errors);
      return;
    }
    const patch = diffPatch(before.ok ? before.payload : {}, after.payload);
    delete patch.source;
    if (!Object.keys(patch).length) {
      router.back();
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setErrors({});
    setBanner(null);
    try {
      if (t.type === 'transfer') await transactions.updateTransfer(t.id, { ...patch, version: t.version });
      else await transactions.update(t.id, { ...patch, version: t.version });
      await qc.invalidateQueries();
      router.back();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'version_conflict') {
        setBanner({ text: 'This entry was changed elsewhere since you opened it. Your edits were NOT saved.', conflict: true });
      } else {
        if (e instanceof ApiError && e.status === 422) {
          setErrors(Object.fromEntries(Object.entries(e.fieldErrors()).map(([k, v]) => [k, v[0]])));
        }
        setBanner({ text: errorMessage(e) });
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Screen>
      {banner ? (
        <Banner tone="danger" text={banner.text} action={banner.conflict ? (
          <Button title="Reload" kind="ghost" onPress={async () => {
            const fresh = await detail.refetch();
            if (fresh.data) setForm(formFromTransaction(fresh.data.transaction));
            setBanner(null);
          }} />
        ) : undefined} />
      ) : null}
      <EntryFormView form={form} setForm={setForm} errors={errors} onSubmit={save} submitting={busy} submitLabel="Save changes"
        lockKind={t.type === 'transfer' || t.type === 'refund'} allowedKinds={['expense', 'income']} />
    </Screen>
  );
}
