import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { transactions } from '../api/endpoints';
import type { Transaction } from '../api/types';
import { qk } from '../data';
import { errorMessage } from '../format';
import { buildPayload, diffPatch, type EntryForm } from '../forms';
import { minorToInput } from '../money';
import { Banner, Button, ErrorState, Loading, PageHead } from '../ui/components';
import { EntryFormView } from '../ui/EntryFormView';

const pad = (n: number) => String(n).padStart(2, '0');

function formFromTransaction(t: Transaction): EntryForm {
  const d = new Date(t.occurred_at); // browser-local wall clock, matching localDateTimeToIso on the way back
  return {
    kind: t.type, amount: minorToInput(t.amount_minor, t.currency), currency: t.currency, title: t.title ?? '',
    merchant: t.merchant ?? '', categoryId: t.category?.id ?? null, accountId: t.account?.id ?? null,
    toAccountId: t.counter_account?.id ?? null, paymentMethodId: t.payment_method?.id ?? null, refundOfId: t.refund_of_id,
    date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}`,
    notes: t.notes ?? '', tags: t.tags.join(', '),
  };
}

export default function TransactionEdit() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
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

  if (detail.isLoading || (t && !form)) return <div className="page"><Loading /></div>;
  if (detail.error || !t || !form) return <div className="page"><ErrorState error={detail.error} onRetry={() => detail.refetch()} /></div>;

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
      navigate(-1);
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
      navigate(-1);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'version_conflict') {
        setBanner({ text: 'This entry was changed somewhere else since you opened it. Your edits were NOT saved.', conflict: true });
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
    <div className="page" style={{ maxWidth: 560 }}>
      <PageHead title="Edit entry" />
      {banner ? (
        <Banner tone="danger" text={banner.text} action={banner.conflict ? (
          <Button kind="ghost" small onClick={async () => {
            const fresh = await detail.refetch();
            if (fresh.data) setForm(formFromTransaction(fresh.data.transaction));
            setBanner(null);
          }}>Reload</Button>
        ) : undefined} />
      ) : null}
      <EntryFormView form={form} setForm={setForm} errors={errors} onSubmit={save} submitting={busy} submitLabel="Save changes"
        lockKind={t.type === 'transfer' || t.type === 'refund'} allowedKinds={['expense', 'income']} />
    </div>
  );
}
