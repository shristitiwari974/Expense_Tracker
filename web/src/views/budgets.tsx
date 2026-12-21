import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { motion } from 'motion/react';
import { ChevronLeft, ChevronRight, Loader2, Pencil, Plus, Target, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { ApiError } from '@/api/client';
import { budgets as budgetsApi } from '@/api/endpoints';
import type { BudgetStatus } from '@/api/types';
import { useCategories, useDisplayPrefs } from '@/data';
import { errorMessage } from '@/format';
import { checkAmount, minorToInput } from '@/money';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ConfirmDialog, FormField, Notice, ResponsiveSheet } from '@/components/app/overlay';
import { AnimatedMoney, EmptyState, ErrorState, Eyebrow, Glyph, Meter, PageHeading, Reveal, StatusDot } from '@/components/app/primitives';
import { useMoney, useReducedMotion, useToday } from '@/hooks/use-app';
import { useBudgets } from '@/hooks/use-ledger';
import { label as periodLabel, monthOf, shift } from '@/lib/period';
import { cn } from '@/lib/utils';
import { activityLink } from './home';

const STATUS_TEXT = { ok: 'On track', warning: 'Close to the limit', over: 'Over budget' } as const;

/** Big ring for the overall budget. */
function Ring({ pct, tone }: { pct: number; tone: 'ok' | 'warning' | 'over' }) {
  const reduced = useReducedMotion();
  const r = 70;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(100, pct));
  return (
    <svg viewBox="0 0 160 160" className="size-44 -rotate-90" aria-hidden>
      <circle cx="80" cy="80" r={r} fill="none" stroke="var(--secondary)" strokeWidth="10" />
      <motion.circle
        cx="80" cy="80" r={r} fill="none" strokeWidth="10" strokeLinecap="round"
        stroke={tone === 'over' ? 'var(--danger)' : tone === 'warning' ? 'var(--warning)' : 'var(--foreground)'}
        strokeDasharray={c} initial={{ strokeDashoffset: c }} animate={{ strokeDashoffset: c - (v / 100) * c }}
        transition={{ duration: reduced ? 0 : 1, ease: [0.22, 1, 0.36, 1] }}
      />
    </svg>
  );
}

type Editor = { budget: BudgetStatus | null; categoryId: string | null; amount: string };

export default function BudgetsView() {
  const today = useToday();
  const money = useMoney();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { currency } = useDisplayPrefs();
  const [month, setMonth] = useState(() => monthOf(today));
  const data = useBudgets(month.from.slice(0, 7));
  const cats = useCategories('expense');
  const [editor, setEditor] = useState<Editor | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [del, setDel] = useState<BudgetStatus | null>(null);

  const b = data.data;
  const used = new Set((b?.categories ?? []).map((x) => x.category?.id));
  const freeCats = (cats.data ?? []).filter((c) => !c.is_archived && !used.has(c.id));
  const isCurrent = month.from.slice(0, 7) === today.slice(0, 7);

  const openEditor = (budget: BudgetStatus | null, categoryId: string | null = null) => {
    setErr(null);
    setEditor({ budget, categoryId: budget ? budget.category?.id ?? null : categoryId, amount: budget ? minorToInput(budget.amount_minor, budget.currency) : '' });
  };

  async function save() {
    if (!editor) return;
    const amt = checkAmount(editor.amount, editor.budget?.currency ?? currency);
    if (!amt.ok) return setErr(amt.error);
    setBusy(true);
    setErr(null);
    try {
      if (editor.budget) await budgetsApi.update(editor.budget.id, amt.normalized, editor.budget.version);
      else await budgetsApi.create({ amount: amt.normalized, category_id: editor.categoryId, currency });
      await qc.invalidateQueries({ queryKey: ['budgets'] });
      toast.success(editor.budget ? 'Budget updated' : 'Budget created');
      setEditor(null);
    } catch (e) {
      setErr(e instanceof ApiError && e.code === 'budget_exists' ? 'There is already a budget for this. Edit that one instead.'
        : e instanceof ApiError && e.code === 'version_conflict' ? 'This budget changed elsewhere. Close and try again.' : errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!del) return;
    setBusy(true);
    try {
      await budgetsApi.remove(del.id, del.version);
      await qc.invalidateQueries({ queryKey: ['budgets'] });
      toast('Budget removed');
      setDel(null);
      setEditor(null);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const o = b?.overall;
  return (
    <div className="space-y-12">
      <PageHeading eyebrow="Budgets" title="Spend on purpose." sub="Monthly limits, checked against what you actually spent.">
        <div className="flex items-center rounded-full border bg-card">
          <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label="Previous month" onClick={() => setMonth(shift(month, -1))}><ChevronLeft className="size-4" /></Button>
          <span className="num min-w-28 text-center text-[13px] font-medium">{periodLabel(month)}</span>
          <Button variant="ghost" size="icon" className="size-8 rounded-full" aria-label="Next month" disabled={isCurrent} onClick={() => setMonth(shift(month, 1))}><ChevronRight className="size-4" /></Button>
        </div>
        <Button className="rounded-full" onClick={() => openEditor(null, o ? freeCats[0]?.id ?? null : null)} disabled={!!o && !freeCats.length}><Plus /> Add budget</Button>
      </PageHeading>

      {data.isLoading ? <Skeleton className="h-56 w-full rounded-2xl" /> : data.error ? <ErrorState error={data.error} onRetry={() => data.refetch()} /> : (
        <>
          {/* Overall */}
          <section aria-label="Monthly budget" className="grid items-center gap-8 rounded-2xl border bg-card p-6 md:grid-cols-[auto_1fr_auto] md:p-8">
            {o ? (
              <>
                <div className="relative mx-auto">
                  <Ring pct={Number(o.percent_used)} tone={o.status} />
                  <div className="absolute inset-0 grid place-items-center text-center">
                    <div>
                      <p className="num font-display text-[44px] leading-none">{Math.round(Number(o.percent_used))}%</p>
                      <p className="mt-1 text-xs text-muted-foreground">used</p>
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-6 sm:grid-cols-3">
                  <div><Eyebrow>Budget</Eyebrow><p className="mt-2 text-[26px] font-medium tracking-[-0.02em]"><AnimatedMoney value={o.amount_minor} format={(m) => money(m)} /></p></div>
                  <div><Eyebrow>Spent</Eyebrow><p className="mt-2 text-[26px] font-medium tracking-[-0.02em]"><AnimatedMoney value={o.spent_minor} format={(m) => money(m)} /></p></div>
                  <div>
                    <Eyebrow>{o.remaining_minor < 0 ? 'Over by' : 'Remaining'}</Eyebrow>
                    <p className={cn('mt-2 text-[26px] font-medium tracking-[-0.02em]', o.remaining_minor < 0 && 'text-danger')}><AnimatedMoney value={Math.abs(o.remaining_minor)} format={(m) => money(m)} /></p>
                  </div>
                  <p className="col-span-2 flex items-center gap-2 text-sm text-muted-foreground sm:col-span-3"><StatusDot tone={o.status} /> {STATUS_TEXT[o.status]}</p>
                </div>
                <div className="flex gap-2 md:flex-col md:items-stretch">
                  <Button variant="outline" size="sm" onClick={() => openEditor(o)}><Pencil /> Edit</Button>
                  <Button variant="ghost" size="sm" onClick={() => setDel(o)}><Trash2 /> Remove</Button>
                </div>
              </>
            ) : (
              <div className="md:col-span-3">
                <EmptyState icon={Target} title="Set a monthly budget" className="py-6"
                  body={`One number for everything you spend in ${periodLabel(month)}. You've spent ${money(b?.total_spent_minor ?? 0)} so far.`}
                  action={<Button onClick={() => openEditor(null, null)}><Plus /> Set monthly budget</Button>} />
              </div>
            )}
          </section>

          {/* Alerts */}
          {b && b.categories.some((x) => x.status !== 'ok') && (
            <Reveal as="section" aria-label="Budget alerts" className="divide-y border-y">
              {b.categories.filter((x) => x.status !== 'ok').map((x) => (
                <div key={x.id} className="flex items-center gap-3 py-3.5 text-[14.5px]">
                  <span className="relative flex size-2">
                    <span className={cn('absolute inline-flex size-full animate-ping rounded-full opacity-50', x.status === 'over' ? 'bg-danger' : 'bg-warning')} />
                    <span className={cn('relative inline-flex size-2 rounded-full', x.status === 'over' ? 'bg-danger' : 'bg-warning')} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="font-medium">{x.category?.name}</span>{' '}
                    <span className="text-muted-foreground">{x.status === 'over' ? `is ${money(-x.remaining_minor)} over its ${money(x.amount_minor)} budget.` : `has used ${Math.round(Number(x.percent_used))}% — ${money(x.remaining_minor)} left.`}</span>
                  </span>
                  <span className={cn('num text-xs font-medium', x.status === 'over' ? 'text-danger' : 'text-warning')}>{Math.round(Number(x.percent_used))}%</span>
                </div>
              ))}
            </Reveal>
          )}

          {/* Categories */}
          <section aria-labelledby="cat-budgets" className="space-y-4">
            <div className="flex items-end justify-between">
              <h2 id="cat-budgets" className="text-[15px] font-medium">Category budgets</h2>
              {freeCats.length > 0 && <Button variant="ghost" size="sm" onClick={() => openEditor(null, freeCats[0].id)}><Plus /> Category budget</Button>}
            </div>
            {!b?.categories.length ? (
              <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
                Give the categories you care about their own limit — dining out, shopping, travel.
              </p>
            ) : (
              <ul className="grid gap-3 md:grid-cols-2">
                {b.categories.map((x, i) => (
                  <motion.li key={x.id} initial={{ opacity: 0, y: 14 }} whileInView={{ opacity: 1, y: 0 }} viewport={{ once: true }}
                    transition={{ delay: i * 0.06, duration: 0.6, ease: [0.22, 1, 0.36, 1] }}
                    className={cn('lift rounded-xl border bg-card p-5', x.status === 'over' && 'border-danger/40')}>
                    <div className="flex items-center gap-3">
                      <Glyph category={x.category ? { id: x.category.id, name: x.category.name, color: x.category.color } : null} size="sm" />
                      <button type="button" className="min-w-0 flex-1 truncate text-left text-[15px] font-medium hover:underline"
                        onClick={() => x.category && navigate(activityLink(month, { category: x.category.id }))}>{x.category?.name}</button>
                      <Button variant="ghost" size="icon" className="size-8" aria-label={`Edit ${x.category?.name} budget`} onClick={() => openEditor(x)}><Pencil className="size-3.5" /></Button>
                    </div>
                    <div className="mt-4 flex items-baseline justify-between">
                      <p className="num text-xl font-medium">{money(x.spent_minor)}</p>
                      <p className="num text-sm text-muted-foreground">of {money(x.amount_minor)}</p>
                    </div>
                    <Meter className="mt-3" value={Number(x.percent_used)} tone={x.status} label={`${x.category?.name} budget used`} />
                    <p className={cn('mt-2.5 flex items-center gap-1.5 text-xs', x.status === 'over' ? 'text-danger' : 'text-muted-foreground')}>
                      <StatusDot tone={x.status} />
                      {x.remaining_minor < 0 ? `${money(-x.remaining_minor)} over` : `${money(x.remaining_minor)} left`} · {Math.round(Number(x.percent_used))}%
                    </p>
                  </motion.li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      <ResponsiveSheet
        open={!!editor} onOpenChange={(v) => !v && setEditor(null)}
        title={editor?.budget ? 'Edit budget' : editor?.categoryId ? 'Category budget' : 'Monthly budget'}
        description="Budgets repeat every month until you change them."
        footer={
          <div className="flex gap-2">
            {editor?.budget && <Button variant="outline" onClick={() => setDel(editor.budget)}><Trash2 /> Remove</Button>}
            <Button className="h-10 flex-1" onClick={save} disabled={busy}>{busy && <Loader2 className="animate-spin" />} Save budget</Button>
          </div>
        }
      >
        {editor && (
          <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); void save(); }}>
            {err && <Notice tone="danger">{err}</Notice>}
            {!editor.budget && o !== undefined && (
              <FormField id="b-cat" label="Applies to">
                <Select value={editor.categoryId ?? '__all'} onValueChange={(v) => setEditor({ ...editor, categoryId: v === '__all' ? null : v })}>
                  <SelectTrigger id="b-cat" className="h-10 w-full"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {!o && <SelectItem value="__all">Everything (monthly budget)</SelectItem>}
                    {freeCats.map((c) => <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </FormField>
            )}
            <div>
              <label htmlFor="b-amt" className="eyebrow">Monthly limit · {editor.budget?.currency ?? currency}</label>
              <Input id="b-amt" inputMode="decimal" autoFocus value={editor.amount} onChange={(e) => setEditor({ ...editor, amount: e.target.value })}
                placeholder="0.00" className="num mt-2 h-16 border-0 border-b bg-transparent px-0 font-display text-5xl shadow-none focus-visible:ring-0 md:text-5xl" />
            </div>
          </form>
        )}
      </ResponsiveSheet>

      <ConfirmDialog open={!!del} onOpenChange={(v) => !v && setDel(null)} title="Remove this budget?" danger busy={busy} confirmLabel="Remove" onConfirm={remove}
        body="Your spending isn't affected — only the limit is removed." />
    </div>
  );
}
