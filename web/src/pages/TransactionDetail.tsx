import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ApiError } from '../api/client';
import { transactions } from '../api/endpoints';
import { qk, useDisplayPrefs } from '../data';
import { errorMessage, formatDate } from '../format';
import { formatMinor } from '../money';
import { Banner, Button, ButtonLink, Chip, ConfirmModal, ErrorState, Loading, Money, Row, Section } from '../ui/components';
import { subtitleFor, TransactionRow } from '../ui/TransactionRow';

const EVENT_LABEL: Record<string, string> = {
  created: 'Created', updated: 'Edited', deleted: 'Deleted', refund_linked: 'Refund linked', refund_unlinked: 'Refund unlinked',
  refund_changed: 'Linked refund changed',
};
const ACTOR_LABEL: Record<string, string> = { user: 'you', ai_agent: 'AI assistant (for you)', system: 'the app' };

function eventLabel(e: string): string {
  if (EVENT_LABEL[e]) return EVENT_LABEL[e];
  return EVENT_LABEL[e.slice(e.lastIndexOf('_') + 1)] ?? e;
}

export default function TransactionDetail() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { format, dateFormat } = useDisplayPrefs();
  const detail = useQuery({ queryKey: qk.txn(id), queryFn: () => transactions.get(id) });
  const [showHistory, setShowHistory] = useState(false);
  const audit = useQuery({ queryKey: qk.audit(id), queryFn: () => transactions.audit(id), enabled: showHistory });
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (detail.isLoading) return <div className="page"><Loading /></div>;
  if (detail.error || !detail.data) return <div className="page"><ErrorState error={detail.error} onRetry={() => detail.refetch()} /></div>;
  const { transaction: t, original_expense, linked_refunds, possible_duplicates } = detail.data;
  const liveRefunds = linked_refunds.filter((r) => !r.is_deleted);

  async function remove(withRefunds: boolean) {
    setBusy(true);
    setError(null);
    try {
      await transactions.remove(t.id, t.version, withRefunds);
      await qc.invalidateQueries();
      setConfirm(false);
      navigate(-1);
    } catch (e) {
      setError(e instanceof ApiError && e.code === 'version_conflict'
        ? 'This entry changed somewhere else. Check it again before deleting.' : errorMessage(e));
      setConfirm(false);
      void detail.refetch();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="page" style={{ maxWidth: 620 }}>
      <Button kind="ghost" onClick={() => navigate(-1)} style={{ paddingLeft: 0 }}>‹ Back</Button>
      {error ? <Banner text={error} tone="danger" /> : null}
      <div className="center" style={{ paddingTop: 8 }}>
        <div className="muted">{t.type[0].toUpperCase() + t.type.slice(1)}</div>
        <div className="display"><Money minor={t.amount_minor} currency={t.currency} format={format} typeHint={t.type} /></div>
        <h2>{t.display_title}</h2>
        <div className="chips" style={{ marginBottom: 0 }}>
          {t.status === 'pending' ? <Chip label="Pending — not counted yet" tone="warning" /> : null}
          {t.source === 'offline_draft' ? <Chip label="Synced from offline draft" tone="info" /> : null}
          {t.source === 'recurring' ? <Chip label="From recurring rule" tone="info" /> : null}
          {t.source === 'ai_agent' ? <Chip label="Added by AI assistant" tone="info" /> : null}
        </div>
      </div>

      <Row title="Date" right={<span>{formatDate(t.occurred_on_local, dateFormat)}</span>} />
      <Row title={t.type === 'transfer' ? 'Accounts' : 'Category · Account'} right={<span className="muted">{subtitleFor(t) || '—'}</span>} />
      {t.merchant ? <Row title="Merchant" right={<span>{t.merchant}</span>} /> : null}
      {t.payment_method ? <Row title="Payment method" right={<span>{t.payment_method.name}</span>} /> : null}
      {t.tags.length ? <Row title="Tags" right={<span className="muted">{t.tags.map((x) => `#${x}`).join(' ')}</span>} /> : null}
      {t.notes ? <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{t.notes}</p> : null}

      {t.type === 'expense' ? (
        <Section title="Refunds">
          <div className="small muted">
            Refunded {formatMinor(t.refunded_minor, t.currency, format)} · refundable {formatMinor(t.refundable_minor, t.currency, format)}
          </div>
          {liveRefunds.map((r) => <TransactionRow key={r.id} t={r} format={format} />)}
          {t.refundable_minor > 0 ? (
            <div style={{ marginTop: 10 }}><ButtonLink to={`/transactions/new?kind=refund&refundOf=${t.id}`} kind="secondary" small>Record a refund</ButtonLink></div>
          ) : null}
        </Section>
      ) : null}

      {original_expense ? <Section title="Refund of"><TransactionRow t={original_expense} format={format} /></Section> : null}

      {possible_duplicates.length ? (
        <Section title="Possible duplicates">
          {possible_duplicates.map((d) => (
            <Fragment key={d.transaction.id}>
              <TransactionRow t={d.transaction} format={format} />
              <div className="small muted">{d.reasons.join(' · ')}</div>
            </Fragment>
          ))}
        </Section>
      ) : null}

      <div className="modal-actions" style={{ marginTop: 28 }}>
        <ButtonLink to={`/transactions/${t.id}/edit`}>Edit</ButtonLink>
        <Button kind="secondary" onClick={() => setConfirm(true)}>Delete</Button>
      </div>
      <Button kind="ghost" onClick={() => setShowHistory(!showHistory)} style={{ marginTop: 12, paddingLeft: 0 }}>
        {showHistory ? 'Hide change history' : 'Show change history'}
      </Button>
      {showHistory ? (audit.isLoading ? <Loading /> : audit.error ? <ErrorState error={audit.error} /> : (
        <div>
          {(audit.data ?? []).map((a) => (
            <Row key={a.seq} title={`${eventLabel(a.event_type)}${a.changed_fields.length ? `: ${a.changed_fields.join(', ')}` : ''}`}
              subtitle={`${new Date(a.created_at).toLocaleString()} · by ${ACTOR_LABEL[a.actor_type] ?? a.actor_type}`} />
          ))}
        </div>
      )) : null}

      <ConfirmModal open={confirm} title="Delete this entry?" confirmLabel="Delete" danger loading={busy}
        onCancel={() => setConfirm(false)} onConfirm={() => remove(liveRefunds.length > 0)}
        message="It will be removed from your totals and lists. Its change history is kept.">
        <TransactionRow t={t} format={format} link={false} />
        {liveRefunds.length ? (
          <Banner tone="warning" text={`${liveRefunds.length} linked refund(s) will be deleted with it, so refunds never point at a missing expense.`} />
        ) : null}
        {t.type === 'transfer' ? <p className="small muted">Both sides of the transfer are removed together.</p> : null}
      </ConfirmModal>
    </div>
  );
}
