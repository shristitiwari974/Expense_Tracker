import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { transactions } from '../api/endpoints';
import type { Duplicate, RefundInput, Transaction, TransactionInput, TransferInput, WriteResult } from '../api/types';
import { qk, useAccounts, useDisplayPrefs } from '../data';
import { errorMessage, todayIn } from '../format';
import { buildPayload, clean, type EntryForm, type EntryKind } from '../forms';
import { formatMinor } from '../money';
import { Banner, Button, ErrorState, Loading, Modal, PageHead } from '../ui/components';
import { EntryFormView } from '../ui/EntryFormView';
import { TransactionRow } from '../ui/TransactionRow';

function nowTime(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const KINDS: EntryKind[] = ['expense', 'income', 'transfer', 'refund'];

export default function TransactionNew() {
  const [params] = useSearchParams();
  const kindParam = params.get('kind') as EntryKind | null;
  const refundOf = params.get('refundOf');
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { currency, timezone, format } = useDisplayPrefs();
  const accs = useAccounts();
  const original = useQuery({ queryKey: qk.txn(refundOf ?? ''), queryFn: () => transactions.get(refundOf!), enabled: !!refundOf });

  const [form, setForm] = useState<EntryForm>({
    kind: kindParam && KINDS.includes(kindParam) ? kindParam : 'expense', amount: '', currency, title: '', merchant: '',
    categoryId: null, accountId: null, toAccountId: null, paymentMethodId: null, refundOfId: refundOf, date: todayIn(timezone),
    time: nowTime(), notes: '', tags: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [banner, setBanner] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dups, setDups] = useState<{ saved: Transaction; list: Duplicate[] } | null>(null);
  const submitting = useRef(false);
  const defaultsApplied = useRef(false);
  // The same payload is always sent with the same Idempotency-Key, so a retry after a dropped
  // connection can never record the entry twice. A changed payload gets a fresh key.
  const lastAttempt = useRef<{ body: string; key: string } | null>(null);

  useEffect(() => {
    if (defaultsApplied.current || !accs.data) return;
    if (refundOf && !original.data) return;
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
  }, [accs.data, original.data, refundOf]);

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
    const payload = clean(built.payload);
    const body = JSON.stringify({ k: built.draftKind, payload });
    if (lastAttempt.current?.body !== body) lastAttempt.current = { body, key: crypto.randomUUID() };
    const key = lastAttempt.current.key;
    submitting.current = true;
    setBusy(true);
    try {
      let result: WriteResult;
      if (built.draftKind === 'transfer') result = await transactions.createTransfer(payload as unknown as TransferInput, key);
      else if (built.draftKind === 'refund') result = await transactions.createRefund(payload as unknown as RefundInput, key);
      else result = await transactions.create(payload as unknown as TransactionInput, key);
      await qc.invalidateQueries();
      if (result.possible_duplicates.length && !result.idempotent_replay) {
        setDups({ saved: result.transaction, list: result.possible_duplicates });
        return;
      }
      navigate(-1);
    } catch (e) {
      if (e instanceof ApiError && e.status === 422) {
        const map: Record<string, string> = {};
        for (const [k, v] of Object.entries(e.fieldErrors())) {
          map[k === 'from_account_id' ? 'accountId' : k === 'to_account_id' ? 'toAccountId' : k] = v[0];
        }
        setErrors(map);
      }
      setBanner(e instanceof ApiError && e.network
        ? `${errorMessage(e)} It may or may not have been saved — press Save again; it will not be recorded twice.`
        : errorMessage(e));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (refundOf && original.isLoading) return <div className="page"><Loading /></div>;
  if (refundOf && original.error) return <div className="page"><ErrorState error={original.error} onRetry={() => original.refetch()} /></div>;

  return (
    <div className="page" style={{ maxWidth: 560 }}>
      <PageHead title={refundOf ? 'Record a refund' : 'Add entry'} />
      {banner ? <Banner text={banner} tone="danger" /> : null}
      <EntryFormView form={form} setForm={setForm} errors={errors} onSubmit={submit} submitting={busy}
        submitLabel={form.kind === 'transfer' ? 'Save transfer' : form.kind === 'refund' ? 'Save refund' : `Save ${form.kind}`}
        lockKind={!!refundOf} refundContext={refundContext} />

      <Modal open={!!dups} title="Saved — possible duplicate" onClose={() => navigate(-1)}>
        <p className="muted">Your entry was saved. It looks similar to:</p>
        {dups?.list.map((d) => (
          <Fragment key={d.transaction.id}>
            <TransactionRow t={d.transaction} format={format} link={false} />
            <div className="small muted" style={{ marginBottom: 8 }}>{d.reasons.join(' · ')}</div>
          </Fragment>
        ))}
        <div className="modal-actions">
          <Button kind="secondary" onClick={() => dups && navigate(`/transactions/${dups.saved.id}`, { replace: true })}>Review new entry</Button>
          <Button onClick={() => navigate(-1)}>Keep both</Button>
        </div>
      </Modal>
    </div>
  );
}
