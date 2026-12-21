import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ApiError } from '../api/client';
import { ai } from '../api/endpoints';
import type { AiAction, AiSummaryAction, Transaction } from '../api/types';
import { useDisplayPrefs } from '../data';
import { errorMessage, formatDate } from '../format';
import { formatMinor, type NumberFormat } from '../money';
import { Banner, Button, Chip } from '../ui/components';
import { TransactionRow } from '../ui/TransactionRow';

const SUGGESTIONS = [
  'How much did I spend this month?',
  'Add ₹200 for lunch.',
  'Show my biggest expenses.',
  'How much did I spend on travel?',
];

type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  actions?: AiAction[];
  degraded?: boolean;
  key?: string; // user messages: the Idempotency-Key, reused on Retry so the server never handles it twice
  failed?: string | null;
};
type DeleteState = { state: 'idle' | 'working' | 'deleted' | 'kept'; error?: string | null };
type Decide = (id: string, confirm: boolean) => void;

const WRITE_TYPES = new Set(['transaction_created', 'transaction_updated']);

export default function Ask() {
  const qc = useQueryClient();
  const prefs = useDisplayPrefs();
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);
  const [deletes, setDeletes] = useState<Record<string, DeleteState>>({});
  const inFlight = useRef(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { document.title = 'Ask AI · Expense Tracker'; }, []);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, sending]);

  const refreshLedger = useCallback(() => {
    for (const key of ['transactions', 'summary', 'transaction', 'audit']) void qc.invalidateQueries({ queryKey: [key] });
  }, [qc]);

  const deliver = useCallback(async (msg: ChatMessage) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      const res = await ai.chat(msg.text, conversationId, msg.key!);
      setConversationId(res.conversation_id);
      setMessages((m) => [
        ...m.map((x) => (x.id === msg.id ? { ...x, failed: null } : x)),
        { id: crypto.randomUUID(), role: 'assistant', text: res.reply, actions: res.actions, degraded: res.degraded },
      ]);
      if (res.actions.some((a) => WRITE_TYPES.has(a.type))) refreshLedger();
    } catch (e) {
      const why = e instanceof ApiError && e.network
        ? 'Not sent: no connection to the server. Nothing was saved.'
        : e instanceof ApiError && e.code === 'ai_unavailable' ? errorMessage(e)
          : `Couldn't get an answer: ${errorMessage(e)}`;
      setMessages((m) => m.map((x) => (x.id === msg.id ? { ...x, failed: why } : x)));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }, [conversationId, refreshLedger]);

  const send = useCallback((raw: string) => {
    const text = raw.trim();
    if (!text || inFlight.current) return;
    const msg: ChatMessage = { id: crypto.randomUUID(), role: 'user', text, key: crypto.randomUUID(), failed: null };
    setMessages((m) => [...m, msg]);
    setInput('');
    void deliver(msg);
  }, [deliver]);

  const decide = useCallback<Decide>(async (actionId, confirm) => {
    setDeletes((d) => ({ ...d, [actionId]: { state: 'working' } }));
    try {
      if (confirm) {
        await ai.confirm(actionId);
        setDeletes((d) => ({ ...d, [actionId]: { state: 'deleted' } }));
        refreshLedger();
      } else {
        await ai.cancel(actionId);
        setDeletes((d) => ({ ...d, [actionId]: { state: 'kept' } }));
      }
    } catch (e) {
      const msg = e instanceof ApiError && e.code === 'version_conflict'
        ? 'It was changed since the assistant found it, so it was not deleted. Ask again to see the latest.'
        : e instanceof ApiError && e.code === 'action_expired'
          ? 'This confirmation expired. Nothing was deleted — ask again.' : errorMessage(e);
      setDeletes((d) => ({ ...d, [actionId]: { state: 'idle', error: msg } }));
    }
  }, [refreshLedger]);

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      send(input);
    }
  }

  const pick = (t: Transaction) => send(`I mean "${t.display_title}" on ${t.occurred_on_local} for ${t.amount} (transaction_id ${t.id}).`);

  return (
    <div className="chat">
      <div className="chat-scroll" aria-live="polite">
        {messages.length === 0 ? (
          <div>
            <h1>Ask about your money</h1>
            <p className="muted">
              Add expenses, find, change or remove entries, and ask about your spending. Everything is saved through the same
              checks as the rest of the app, and deleting always needs your click.
            </p>
            <div className="label" style={{ marginTop: 24, marginBottom: 8 }}>Try asking</div>
            <div className="chips">{SUGGESTIONS.map((s) => <Chip key={s} label={s} onClick={() => send(s)} />)}</div>
          </div>
        ) : (
          <>
            <div style={{ alignSelf: 'flex-end' }}>
              <Button kind="ghost" small disabled={sending} onClick={() => { setMessages([]); setConversationId(null); setDeletes({}); }}>New chat</Button>
            </div>
            {messages.map((m) => m.role === 'user' ? (
              <div key={m.id} style={{ alignSelf: 'flex-end', maxWidth: '85%', textAlign: 'right' }}>
                <div className="bubble user" style={{ maxWidth: '100%', textAlign: 'left' }}>{m.text}</div>
                {m.failed ? (
                  <div style={{ marginTop: 4 }}>
                    <div className="small danger-text">{m.failed}</div>
                    <Button kind="ghost" small disabled={sending} onClick={() => void deliver(m)}>Retry</Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div key={m.id} className="assistant-block">
                <div className="bubble assistant">{m.text}</div>
                {m.degraded ? <Banner tone="warning" text="The assistant couldn't finish its answer. The cards below show what was actually done." /> : null}
                {(m.actions ?? []).map((a, i) => (
                  <ActionCard key={`${m.id}-${i}`} a={a} format={prefs.format} dateFormat={prefs.dateFormat} deletes={deletes} onDecide={decide} onPick={pick} />
                ))}
              </div>
            ))}
            {sending ? <div className="bubble assistant muted" role="status" style={{ alignSelf: 'flex-start' }}><span className="spinner" aria-hidden /> Working on it…</div> : null}
          </>
        )}
        <div ref={endRef} />
      </div>
      <form className="composer" onSubmit={(e) => { e.preventDefault(); send(input); }}>
        <textarea className="input" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={onKey}
          placeholder="e.g. I spent 500 on groceries today" aria-label="Message the assistant" maxLength={2000} rows={1} />
        <Button type="submit" disabled={sending || !input.trim()} aria-label="Send">Send</Button>
      </form>
    </div>
  );
}

function Card({ title, tone, children }: { title: string; tone?: 'success' | 'warning' | 'danger'; children: ReactNode }) {
  const cls = tone === 'success' ? 'income' : tone === 'warning' ? 'warning-text' : tone === 'danger' ? 'danger-text' : 'muted';
  return (
    <div className="ai-card">
      <div className={`label ${cls}`} style={{ color: tone ? undefined : 'var(--muted)', marginBottom: 4 }}>{title}</div>
      {children}
    </div>
  );
}

function ActionCard({ a, format, dateFormat, deletes, onDecide, onPick }:
  { a: AiAction; format: NumberFormat; dateFormat: string; deletes: Record<string, DeleteState>; onDecide: Decide; onPick: (t: Transaction) => void }) {
  switch (a.type) {
    case 'transaction_created':
      return (
        <Card title={a.idempotent_replay ? 'Already saved' : 'Saved to your ledger'} tone="success">
          <TransactionRow t={a.transaction} format={format} />
          {a.possible_duplicates.length > 0
            ? <div className="small warning-text">Possible duplicate of {a.possible_duplicates.length} similar entr{a.possible_duplicates.length === 1 ? 'y' : 'ies'} — open it to review.</div>
            : null}
        </Card>
      );
    case 'transaction_updated':
      return (
        <Card title="Updated" tone="success">
          <TransactionRow t={a.transaction} format={format} />
          <div className="small muted">Was {formatMinor(a.previous.amount_minor, a.previous.currency, format)} · {a.previous.display_title}</div>
        </Card>
      );
    case 'transactions_found':
      return (
        <Card title={a.items.length ? `Found ${a.items.length}${a.has_more ? '+' : ''}` : 'Nothing found'}>
          {a.items.map((t) => <TransactionRow key={t.id} t={t} format={format} />)}
        </Card>
      );
    case 'choose_transaction':
      return (
        <Card title={`Which one should I ${a.purpose}?`} tone="warning">
          {a.items.map((t) => (
            <button key={t.id} type="button" className="row clickable" onClick={() => onPick(t)}>
              <div className="grow">
                <div className="title">{t.display_title}</div>
                <div className="small muted">{formatDate(t.occurred_on_local, dateFormat)}{t.category ? ` · ${t.category.name}` : ''}</div>
              </div>
              <span className="tabular">{formatMinor(t.amount_minor, t.currency, format)}</span>
            </button>
          ))}
        </Card>
      );
    case 'confirm_delete': {
      const st = deletes[a.action_id] ?? { state: 'idle' };
      if (st.state === 'deleted') return <Card title="Deleted" tone="success"><div className="muted">{a.transaction.display_title} was removed from your ledger.</div></Card>;
      if (st.state === 'kept') return <Card title="Kept"><div className="muted">Nothing was deleted.</div></Card>;
      return (
        <Card title="Delete this entry?" tone="danger">
          <TransactionRow t={a.transaction} format={format} link={false} />
          <div className="small muted">Nothing is deleted until you click Delete.</div>
          {st.error ? <div className="small danger-text">{st.error}</div> : null}
          <div className="modal-actions">
            <Button kind="secondary" disabled={st.state === 'working'} onClick={() => onDecide(a.action_id, false)}>Keep</Button>
            <Button kind="danger" loading={st.state === 'working'} onClick={() => onDecide(a.action_id, true)}>Delete</Button>
          </div>
        </Card>
      );
    }
    case 'spending_summary':
      return <SummaryCard s={a} format={format} dateFormat={dateFormat} />;
    default:
      return null;
  }
}

function SummaryCard({ s, format, dateFormat }: { s: AiSummaryAction; format: NumberFormat; dateFormat: string }) {
  const money = (m: number) => formatMinor(m, s.currency, format);
  const headline = s.category ? s.category.net_spending_minor : s.net_spending_minor;
  const cmp = s.comparison;
  const line = (label: string, value: string, muted?: boolean) => (
    <div key={label} style={{ display: 'flex', justifyContent: 'space-between' }} className="small">
      <span className={muted ? 'muted' : ''}>{label}</span><span className="tabular">{value}</span>
    </div>
  );
  return (
    <Card title={`${s.label}${s.category ? ` · ${s.category.name}` : ''}`}>
      <div className="small muted">{formatDate(s.date_from, dateFormat)} – {formatDate(s.date_to, dateFormat)}</div>
      <div className="tabular" style={{ fontSize: 22, fontWeight: 700, margin: '4px 0' }}>{money(headline)}</div>
      <div className="small muted">spent (expenses minus refunds)</div>
      {cmp ? (
        <div className={`small ${cmp.change_minor > 0 ? 'expense' : cmp.change_minor < 0 ? 'income' : 'muted'}`} style={{ marginTop: 4 }}>
          {cmp.change_minor === 0 ? 'Same as' : `${money(Math.abs(cmp.change_minor))} ${cmp.change_minor > 0 ? 'more' : 'less'} than`}{' '}
          {formatDate(cmp.date_from, dateFormat)} – {formatDate(cmp.date_to, dateFormat)} ({money(cmp.net_spending_minor)}
          {cmp.change_percent ? `, ${cmp.change_minor > 0 ? '+' : ''}${cmp.change_percent}%` : ''})
        </div>
      ) : null}
      {!s.category ? (
        <div style={{ marginTop: 8 }}>
          {line('Income', money(s.income_total_minor))}
          {line('Net cash flow', money(s.net_cash_flow_minor))}
          {s.by_category.slice(0, 5).map((b) => line(b.name, money(b.net_spending_minor), true))}
        </div>
      ) : null}
      {s.biggest_expenses.length ? (
        <div style={{ marginTop: 8 }}>
          <div className="label">Biggest expenses</div>
          {s.biggest_expenses.map((t) => <TransactionRow key={t.id} t={t} format={format} />)}
        </div>
      ) : null}
    </Card>
  );
}
