/**
 * The assistant's visual vocabulary. Every card that shows money is built from what the server returned
 * (stored ledger rows, computed summaries, budget status) — never from the model's free text.
 */
import { useRef, useState, type ReactNode } from 'react';
import { motion } from 'motion/react';
import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Check, CircleHelp, FileText, Image as ImageIcon, Loader2, RotateCcw, Sparkles, Trash2,
} from 'lucide-react';
import { ApiError } from '@/api/client';
import { transactions } from '@/api/endpoints';
import type { AiAction, AiSummaryAction, Duplicate, Extraction, Transaction } from '@/api/types';
import { useCategories, useDisplayPrefs } from '@/data';
import { errorMessage, formatDate, localDateTimeToIso } from '@/format';
import { checkAmount, formatMinor } from '@/money';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { BarList, Sparkline } from '@/components/charts';
import { Notice } from '@/components/app/overlay';
import { Glyph, Meter, StatusDot } from '@/components/app/primitives';
import { TransactionRow } from '@/components/app/transaction-row';
import { useBudgets } from '@/hooks/use-ledger';
import { useMoney } from '@/hooks/use-app';
import { cn } from '@/lib/utils';
import { fileSize } from './media';
import { chat, type Attachment, type Msg, type Stage } from './store';

const ease = [0.22, 1, 0.36, 1] as const;

export function Card({ children, className, tone }: { children: ReactNode; className?: string; tone?: 'default' | 'success' | 'warning' | 'danger' }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.99 }} animate={{ opacity: 1, y: 0, scale: 1 }} transition={{ duration: 0.4, ease }}
      className={cn('overflow-hidden rounded-2xl border bg-card', tone === 'warning' && 'border-warning/40', tone === 'danger' && 'border-danger/40', className)}
    >
      {children}
    </motion.div>
  );
}

function CardHead({ icon, title, right }: { icon?: ReactNode; title: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex items-center gap-2 border-b px-4 py-2.5 text-[12px] font-medium text-muted-foreground">
      {icon}{title}<span className="ml-auto">{right}</span>
    </div>
  );
}

/** Animated check that draws itself: shown only after the server confirmed a save. */
export function SavedMark({ label = 'Saved' }: { label?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-positive">
      <span className="grid size-[18px] place-items-center rounded-full bg-lime text-[#17191c]">
        <svg viewBox="0 0 16 16" className="size-3" aria-hidden>
          <motion.path d="M3.5 8.5l3 3 6-7" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round"
            initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: 0.45, delay: 0.15, ease }} />
        </svg>
      </span>
      {label}
    </span>
  );
}

// ---------------------------------------------------------------- 1. plain answer

export function AssistantText({ text, degraded }: { text: string; degraded?: boolean }) {
  return (
    <div className="max-w-[60ch]">
      <p className="text-[16px] leading-relaxed whitespace-pre-wrap md:text-[17px]">{text}</p>
      {degraded && <p className="mt-2 text-xs text-muted-foreground">The assistant was partly unavailable, so this answer may be limited.</p>}
    </div>
  );
}

// ---------------------------------------------------------------- 2. saved entries (grouped)

function SavedEntry({ t, replay, duplicates, onOpen }: { t: Transaction; replay?: boolean; duplicates?: number; onOpen: (t: Transaction) => void }) {
  const { format } = useDisplayPrefs();
  return (
    <button type="button" onClick={() => onOpen(t)} aria-label={`Open ${t.display_title}`}
      className="flex min-w-0 flex-1 basis-56 flex-col gap-4 rounded-xl border bg-background/60 p-4 text-left transition-colors hover:bg-secondary/60">
      <div className="flex items-center justify-between gap-2">
        <Glyph category={t.category} type={t.type} size="sm" />
        <SavedMark label={replay ? 'Already saved' : 'Saved'} />
      </div>
      <div className="min-w-0">
        <p className="truncate text-[15px] font-medium">{t.display_title}</p>
        <p className="num mt-1 font-display text-[34px] leading-none">{t.type === 'income' || t.type === 'refund' ? '+' : ''}{formatMinor(t.amount_minor, t.currency, format)}</p>
        <p className="mt-2 truncate text-[12.5px] text-muted-foreground">{t.category?.name ?? 'Uncategorised'} · {t.occurred_on_local}</p>
      </div>
      {!!duplicates && <p className="text-[12px] text-warning">Looks like {duplicates} existing entr{duplicates === 1 ? 'y' : 'ies'} — open to review.</p>}
    </button>
  );
}

// ---------------------------------------------------------------- 7. budget warning (from the server's budget status)

function BudgetWarning({ t }: { t: Transaction }) {
  const money = useMoney();
  const b = useBudgets(t.occurred_on_local.slice(0, 7));
  if (t.type !== 'expense' || !t.category) return null;
  const hit = b.data?.categories.find((x) => x.category?.id === t.category!.id && x.status !== 'ok');
  if (!hit) return null;
  return (
    <Card tone={hit.status === 'over' ? 'danger' : 'warning'}>
      <div className="flex items-start gap-3 p-4">
        <span className={cn('grid size-8 shrink-0 place-items-center rounded-full', hit.status === 'over' ? 'bg-danger-soft text-danger' : 'bg-warning-soft text-warning')}>
          <AlertTriangle className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            {hit.status === 'over' ? `${hit.category?.name} is ${money(-hit.remaining_minor)} over budget` : `${hit.category?.name} has used ${Math.round(Number(hit.percent_used))}% of its budget`}
          </p>
          <p className="num mt-0.5 text-xs text-muted-foreground">{money(hit.spent_minor)} of {money(hit.amount_minor)} this month</p>
          <Meter className="mt-3" value={Number(hit.percent_used)} tone={hit.status} label="Budget used" />
        </div>
      </div>
    </Card>
  );
}

// ---------------------------------------------------------------- 3–5. summary, chart, categories

function SummaryCard({ s }: { s: AiSummaryAction }) {
  const { format, dateFormat } = useDisplayPrefs();
  const money = (m: number) => formatMinor(m, s.currency, format);
  const headline = s.category ? s.category.net_spending_minor : s.net_spending_minor;
  const cmp = s.comparison;
  const total = s.by_category.reduce((a, b) => a + Math.max(0, b.net_spending_minor), 0);
  const slices = s.by_category.filter((b) => b.net_spending_minor > 0).map((b) => ({ key: b.name, name: b.name, minor: b.net_spending_minor, share: total ? b.net_spending_minor / total : 0 }));
  const spark = s.biggest_expenses.slice().reverse().map((t) => t.amount_minor);
  return (
    <Card>
      <CardHead icon={<Sparkles className="size-3.5" />} title={`${s.label}${s.category ? ` · ${s.category.name}` : ''}`} right={`${formatDate(s.date_from, dateFormat)} – ${formatDate(s.date_to, dateFormat)}`} />
      <div className="grid gap-6 p-5 md:grid-cols-[1fr_1.2fr]">
        <div>
          <p className="eyebrow">Spent</p>
          <p className="num mt-2 font-display text-[52px] leading-none">{money(headline)}</p>
          {cmp && (
            <p className={cn('mt-3 text-[13px]', cmp.change_minor > 0 ? 'text-danger' : cmp.change_minor < 0 ? 'text-positive' : 'text-muted-foreground')}>
              {cmp.change_minor === 0 ? 'Same as' : `${cmp.change_minor > 0 ? '↑' : '↓'} ${money(Math.abs(cmp.change_minor))}${cmp.change_percent ? ` (${cmp.change_percent}%)` : ''} vs`}{' '}
              <span className="text-muted-foreground">{formatDate(cmp.date_from, dateFormat)} – {formatDate(cmp.date_to, dateFormat)}</span>
            </p>
          )}
          {!s.category && (
            <dl className="mt-5 grid grid-cols-2 gap-4 border-t pt-4 text-sm">
              <div><dt className="text-xs text-muted-foreground">Income</dt><dd className="num mt-1 font-medium">{money(s.income_total_minor)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Net cash flow</dt><dd className="num mt-1 font-medium">{money(s.net_cash_flow_minor)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Entries</dt><dd className="num mt-1 font-medium">{s.transaction_count}</dd></div>
              <div><dt className="text-xs text-muted-foreground">Refunds</dt><dd className="num mt-1 font-medium">{money(s.refund_total_minor)}</dd></div>
            </dl>
          )}
        </div>
        <div className="min-w-0">
          {slices.length > 0 ? (
            <>
              <p className="eyebrow mb-2">By category</p>
              <BarList slices={slices} colored max={5} />
            </>
          ) : spark.length > 1 ? <Sparkline values={spark} height={80} /> : null}
        </div>
      </div>
      {s.biggest_expenses.length > 0 && (
        <div className="border-t px-5 pt-3 pb-2">
          <p className="eyebrow">Biggest expenses</p>
          <div className="divide-y">{s.biggest_expenses.map((t) => <TransactionRow key={t.id} t={t} showDate compact />)}</div>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- action router

type DeleteState = { state: 'idle' | 'working' | 'deleted' | 'kept'; error?: string | null };

export function Actions({ actions, deletes, onDecide, onPick, onOpen }: {
  actions: AiAction[]; deletes: Record<string, DeleteState>; onDecide: (id: string, confirm: boolean) => void;
  onPick: (t: Transaction) => void; onOpen: (t: Transaction) => void;
}) {
  const created = actions.filter((a): a is Extract<AiAction, { type: 'transaction_created' }> => a.type === 'transaction_created');
  const rest = actions.filter((a) => a.type !== 'transaction_created');
  return (
    <div className="space-y-3">
      {created.length > 0 && (
        <>
          <Card>
            <CardHead icon={<Check className="size-3.5" />} title={created.length > 1 ? `${created.length} entries saved to your ledger` : 'Saved to your ledger'} />
            <div className="flex flex-wrap gap-3 p-3">
              {created.map((a) => <SavedEntry key={a.transaction.id} t={a.transaction} replay={a.idempotent_replay} duplicates={a.possible_duplicates.length} onOpen={onOpen} />)}
            </div>
          </Card>
          {created.map((a) => <BudgetWarning key={`bw-${a.transaction.id}`} t={a.transaction} />)}
        </>
      )}
      {rest.map((a, i) => <ActionCard key={i} a={a} deletes={deletes} onDecide={onDecide} onPick={onPick} onOpen={onOpen} />)}
    </div>
  );
}

function ActionCard({ a, deletes, onDecide, onPick, onOpen }: {
  a: AiAction; deletes: Record<string, DeleteState>; onDecide: (id: string, confirm: boolean) => void; onPick: (t: Transaction) => void; onOpen: (t: Transaction) => void;
}) {
  const { format, dateFormat } = useDisplayPrefs();
  switch (a.type) {
    case 'transaction_updated':
      return (
        <Card>
          <CardHead icon={<Check className="size-3.5" />} title="Updated" right={<SavedMark />} />
          <div className="px-4"><TransactionRow t={a.transaction} onOpen={onOpen} showDate /></div>
          <p className="border-t px-4 py-2 text-xs text-muted-foreground">
            Was {formatMinor(a.previous.amount_minor, a.previous.currency, format)} · {a.previous.display_title}
            {a.changed_fields.length ? ` — changed ${a.changed_fields.join(', ')}` : ''}
          </p>
        </Card>
      );
    case 'transactions_found':
      return (
        <Card>
          <CardHead title={a.items.length ? `${a.items.length}${a.has_more ? '+' : ''} matching entries` : 'No matching entries'} />
          {a.items.length > 0 && <div className="divide-y px-4">{a.items.map((t) => <TransactionRow key={t.id} t={t} onOpen={onOpen} showDate />)}</div>}
        </Card>
      );
    case 'choose_transaction':
      return (
        <Card tone="warning">
          <CardHead icon={<CircleHelp className="size-3.5" />} title={`Which one should I ${a.purpose}?`} />
          <div className="divide-y px-2">
            {a.items.map((t) => (
              <button key={t.id} type="button" onClick={() => onPick(t)} className="flex w-full items-center gap-3 rounded-lg px-2 py-3 text-left hover:bg-secondary/60">
                <Glyph category={t.category} type={t.type} size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{t.display_title}</span>
                  <span className="block text-xs text-muted-foreground">{formatDate(t.occurred_on_local, dateFormat)}{t.category ? ` · ${t.category.name}` : ''}</span>
                </span>
                <span className="num text-sm">{formatMinor(t.amount_minor, t.currency, format)}</span>
              </button>
            ))}
          </div>
        </Card>
      );
    case 'confirm_delete': {
      const st = deletes[a.action_id] ?? { state: 'idle' };
      if (st.state === 'deleted') return <Card><div className="flex items-center gap-2 p-4 text-sm"><Check className="size-4 text-positive" /> {a.transaction.display_title} was deleted.</div></Card>;
      if (st.state === 'kept') return <Card><div className="p-4 text-sm text-muted-foreground">Kept — nothing was deleted.</div></Card>;
      return (
        <Card tone="danger">
          <CardHead icon={<Trash2 className="size-3.5" />} title="Confirm delete" />
          <div className="px-4"><TransactionRow t={a.transaction} showDate /></div>
          <div className="border-t p-4">
            <p className="text-xs text-muted-foreground">Nothing is deleted until you press Delete.</p>
            {st.error && <p className="mt-2 text-xs text-danger" role="alert">{st.error}</p>}
            <div className="mt-3 flex gap-2">
              <Button variant="outline" size="sm" disabled={st.state === 'working'} onClick={() => onDecide(a.action_id, false)}>Keep it</Button>
              <Button variant="destructive" size="sm" disabled={st.state === 'working'} onClick={() => onDecide(a.action_id, true)}>
                {st.state === 'working' && <Loader2 className="animate-spin" />} Delete
              </Button>
            </div>
          </div>
        </Card>
      );
    }
    case 'spending_summary':
      return <SummaryCard s={a} />;
    default:
      return null;
  }
}

// ---------------------------------------------------------------- 12. processing status

const STAGE_LABEL: Record<Stage, string> = {
  preparing: 'Preparing file', uploading: 'Uploading', reading: 'Uploading and reading the document', transcribing: 'Transcribing audio',
  extracting: 'Extracting financial details', checking: 'Checking for duplicates', saving: 'Saving transaction', done: 'Completed', failed: 'Failed',
};

export function StatusLine({ m }: { m: Extract<Msg, { role: 'status' }> }) {
  const idx = m.stages.indexOf(m.current);
  return (
    <div className="flex flex-col gap-2" role="status" aria-live="polite">
      <p className="text-[13px] font-medium">{m.label}</p>
      <ol className="flex flex-wrap gap-x-4 gap-y-1.5">
        {m.stages.map((s, i) => {
          const done = m.current === 'done' || i < idx;
          const active = i === idx && m.current !== 'done' && m.current !== 'failed';
          const failed = m.current === 'failed' && i === m.stages.length - 1;
          return (
            <li key={s} className={cn('flex items-center gap-1.5 text-[12.5px]', done ? 'text-foreground' : active ? 'text-foreground' : 'text-muted-foreground/60')}>
              {done ? <Check className="size-3.5 text-positive" /> : active ? <Loader2 className="size-3.5 animate-spin" /> : failed ? <AlertTriangle className="size-3.5 text-danger" /> : <span className="size-1.5 rounded-full bg-current" />}
              {STAGE_LABEL[s]}
            </li>
          );
        })}
      </ol>
      {m.error && <p className="text-[12.5px] text-danger">{m.error}</p>}
    </div>
  );
}

/** Thinking indicator for plain chat: honest — it only says the assistant is working. */
export function Thinking({ since }: { since: number }) {
  const secs = Math.floor((Date.now() - since) / 1000);
  return (
    <div className="flex items-center gap-3 text-[13px] text-muted-foreground" role="status">
      <span className="flex gap-1" aria-hidden>
        {[0, 1, 2].map((i) => (
          <motion.span key={i} className="size-1.5 rounded-full bg-foreground" animate={{ opacity: [0.2, 1, 0.2] }} transition={{ duration: 1.2, repeat: Infinity, delay: i * 0.18 }} />
        ))}
      </span>
      {secs < 12 ? 'Working on it' : secs < 45 ? 'Still working — the AI is taking a little longer than usual' : 'Still working — the server may have been asleep; this can take up to a minute'}
    </div>
  );
}

// ---------------------------------------------------------------- 11. error

export function ErrorBubble({ text }: { text: string }) {
  return (
    <div role="alert" className="flex max-w-[60ch] items-start gap-2.5 rounded-xl border border-danger/30 bg-danger-soft px-4 py-3 text-sm">
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" /> <span>{text}</span>
    </div>
  );
}

// ---------------------------------------------------------------- attachments

export function AttachmentChip({ a, state }: { a: Attachment; state?: ReactNode }) {
  return (
    <div className="flex max-w-72 items-center gap-3 rounded-xl border bg-card p-2 pr-3">
      {a.thumb ? <img src={a.thumb} alt="" className="size-11 rounded-lg object-cover" /> : (
        <span className="grid size-11 place-items-center rounded-lg bg-secondary">{a.kind === 'pdf' ? <FileText className="size-5" strokeWidth={1.5} /> : <ImageIcon className="size-5" strokeWidth={1.5} />}</span>
      )}
      <div className="min-w-0 flex-1">
        <p className="truncate text-[13px] font-medium">{a.name}</p>
        <p className="text-[11.5px] text-muted-foreground">{a.kind === 'pdf' ? 'PDF' : 'Photo'} · {fileSize(a.size)}</p>
      </div>
      {state}
    </div>
  );
}

// ---------------------------------------------------------------- 8–9. receipt / invoice preview with save

type SaveStage = 'idle' | 'checking' | 'saving';

export function ExtractionCard({ m, onOpen }: { m: Extract<Msg, { role: 'extraction' }>; onOpen: (t: Transaction) => void }) {
  const x: Extraction = m.extraction;
  const qc = useQueryClient();
  const { currency: defCurrency, format } = useDisplayPrefs();
  const cats = useCategories('expense');
  const [form, setForm] = useState({
    title: x.title ?? x.merchant ?? '', merchant: x.merchant ?? '', amount: x.total ?? '', date: x.date ?? new Date().toISOString().slice(0, 10),
    currency: x.currency ?? defCurrency, categoryId: x.suggested_category?.id ?? null as string | null,
  });
  const [stage, setStage] = useState<SaveStage>('idle');
  const [error, setError] = useState<string | null>(null);
  const [dups, setDups] = useState<Duplicate[] | null>(null);
  const attempt = useRef<{ body: string; key: string } | null>(null);
  const isInvoice = x.document_type === 'invoice';

  if (m.saved) {
    return (
      <Card>
        <CardHead icon={isInvoice ? <FileText className="size-3.5" /> : <ImageIcon className="size-3.5" />} title={`From ${m.attachment.name}`} right={<SavedMark />} />
        <div className="px-4"><TransactionRow t={m.saved} onOpen={onOpen} showDate /></div>
      </Card>
    );
  }
  if (m.dismissed) return <p className="text-sm text-muted-foreground">Discarded — nothing was saved from {m.attachment.name}.</p>;

  async function save(skipDupCheck = false) {
    setError(null);
    const amt = checkAmount(form.amount, form.currency);
    if (!amt.ok) {
      setError(amt.error);
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.date)) {
      setError('Enter the date as YYYY-MM-DD.');
      return;
    }
    const payload = Object.fromEntries(Object.entries({
      type: 'expense' as const, amount: amt.normalized, currency: form.currency, occurred_at: localDateTimeToIso(form.date, '12:00'),
      title: form.title.trim() || undefined, merchant: form.merchant.trim() || undefined, category_id: form.categoryId ?? undefined,
      notes: isInvoice && x.items.length ? x.items.map((i) => `${i.description}${i.amount ? ` — ${i.amount}` : ''}`).join('\n').slice(0, 2000) : undefined,
    }).filter(([, v]) => v !== undefined)) as unknown as Parameters<typeof transactions.create>[0];
    try {
      if (!skipDupCheck) {
        setStage('checking');
        const found = await transactions.duplicateCheck(payload);
        if (found.length) {
          setDups(found);
          setStage('idle');
          return;
        }
      }
      setStage('saving');
      const body = JSON.stringify(payload);
      if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
      const res = await transactions.create(payload, attempt.current.key);
      await qc.invalidateQueries();
      chat.patch(m.id, { saved: res.transaction });
    } catch (e) {
      setError(e instanceof ApiError && e.network ? `${errorMessage(e)} Press Save again — it won't be recorded twice.` : errorMessage(e));
    } finally {
      setStage('idle');
    }
  }

  const busy = stage !== 'idle';
  const preview = checkAmount(form.amount, form.currency);
  return (
    <Card>
      <CardHead
        icon={isInvoice ? <FileText className="size-3.5" /> : <ImageIcon className="size-3.5" />}
        title={`${isInvoice ? 'Invoice' : x.document_type === 'receipt' ? 'Receipt' : 'Document'} · ${m.attachment.name}`}
        right={<span className="flex items-center gap-1.5"><StatusDot tone={x.confidence === 'high' ? 'ok' : x.confidence === 'medium' ? 'warning' : 'over'} /> {x.confidence} confidence</span>}
      />
      <div className="grid gap-5 p-4 md:grid-cols-[auto_1fr]">
        {m.attachment.thumb && <img src={m.attachment.thumb} alt={`Preview of ${m.attachment.name}`} className="hidden h-44 w-32 rounded-lg border object-cover md:block" />}
        <div className="min-w-0 space-y-4">
          <div>
            <label htmlFor={`${m.id}-amt`} className="eyebrow">Total · {form.currency}</label>
            <input id={`${m.id}-amt`} inputMode="decimal" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} placeholder="0.00"
              className="num mt-1 w-full border-0 border-b bg-transparent pb-1 font-display text-5xl leading-none outline-none focus:border-foreground" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1 text-xs text-muted-foreground">Title<Input value={form.title} maxLength={120} onChange={(e) => setForm({ ...form, title: e.target.value })} className="h-9" /></label>
            <label className="space-y-1 text-xs text-muted-foreground">Merchant<Input value={form.merchant} maxLength={120} onChange={(e) => setForm({ ...form, merchant: e.target.value })} className="h-9" /></label>
            <label className="space-y-1 text-xs text-muted-foreground">Date<Input type="date" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} className="h-9" /></label>
            <div className="space-y-1 text-xs text-muted-foreground">
              <span>Category</span>
              <Select value={form.categoryId ?? '__none'} onValueChange={(v) => setForm({ ...form, categoryId: v === '__none' ? null : v })}>
                <SelectTrigger className="h-9 w-full" aria-label="Category"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none">Uncategorised</SelectItem>
                  {(cats.data ?? []).filter((c) => !c.is_archived).map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>
          {x.items.length > 0 && (
            <details className="rounded-lg border bg-background/50 px-3 py-2 text-sm" open={isInvoice}>
              <summary className="cursor-pointer text-xs font-medium text-muted-foreground">{x.items.length} line item{x.items.length > 1 ? 's' : ''}</summary>
              <ul className="mt-2 divide-y">
                {x.items.map((it, i) => (
                  <li key={i} className="flex gap-3 py-1.5"><span className="min-w-0 flex-1 truncate">{it.description}</span>{it.amount && <span className="num text-muted-foreground">{it.amount}</span>}</li>
                ))}
              </ul>
            </details>
          )}
          {x.warnings.map((w) => <p key={w} className="text-xs text-warning">{w}</p>)}
          {dups && (
            <Notice tone="warning">
              <p className="font-medium">This looks like something already saved:</p>
              {dups.map((d) => <TransactionRow key={d.transaction.id} t={d.transaction} onOpen={onOpen} showDate compact />)}
            </Notice>
          )}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => save(!!dups)} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : <Check />}
              {stage === 'checking' ? 'Checking for duplicates…' : stage === 'saving' ? 'Saving…' : dups ? 'Save anyway' : `Save ${preview.ok ? formatMinor(preview.minor, form.currency, format) : 'expense'}`}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => chat.patch(m.id, { dismissed: true })}>Discard</Button>
            <span className="text-xs text-muted-foreground">Nothing is saved until you press Save.</span>
          </div>
        </div>
      </div>
    </Card>
  );
}

export function RetryLink({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" disabled={disabled} onClick={onClick} className="inline-flex items-center gap-1 text-xs font-medium underline-offset-4 hover:underline disabled:opacity-50">
      <RotateCcw className="size-3" /> Retry
    </button>
  );
}
