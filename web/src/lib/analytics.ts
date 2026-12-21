/**
 * Pure reductions over ledger entries for charts, breakdowns and insights. Everything works in integer
 * minor units. "Spending" follows the ledger's rule: completed expenses minus refunds; transfers and
 * pending entries never count. Server totals (/transactions/summary, /budgets) stay the authority for
 * headline numbers; these helpers shape the detail around them.
 */
import type { BudgetOverview, Transaction } from '../api/types';
import { addDays, daysBetween, monthName, toDate, weekOf } from './period';

const counted = (t: Transaction) => t.status === 'completed' && !t.is_deleted;

export interface Totals { expense: number; refund: number; income: number; spending: number; net: number; count: number }

export function totals(txns: Transaction[]): Totals {
  const out = { expense: 0, refund: 0, income: 0, spending: 0, net: 0, count: 0 };
  for (const t of txns) {
    if (!counted(t) || t.type === 'transfer') continue;
    out.count += 1;
    if (t.type === 'expense') out.expense += t.amount_minor;
    else if (t.type === 'refund') out.refund += t.amount_minor;
    else if (t.type === 'income') out.income += t.amount_minor;
  }
  out.spending = out.expense - out.refund;
  out.net = out.income - out.spending;
  return out;
}

export interface DayPoint { day: string; spending: number; income: number; cumulative: number }

/** One point per calendar day in [from, to], so charts have no gaps. */
export function daily(txns: Transaction[], from: string, to: string): DayPoint[] {
  const n = Math.max(0, Math.min(daysBetween(from, to), 400));
  const idx = new Map<string, DayPoint>();
  const out: DayPoint[] = [];
  for (let i = 0; i < n; i++) {
    const day = addDays(from, i);
    const p = { day, spending: 0, income: 0, cumulative: 0 };
    idx.set(day, p);
    out.push(p);
  }
  for (const t of txns) {
    if (!counted(t)) continue;
    const p = idx.get(t.occurred_on_local);
    if (!p) continue;
    if (t.type === 'expense') p.spending += t.amount_minor;
    else if (t.type === 'refund') p.spending -= t.amount_minor;
    else if (t.type === 'income') p.income += t.amount_minor;
  }
  let run = 0;
  for (const p of out) {
    run += p.spending;
    p.cumulative = run;
  }
  return out;
}

export interface MonthPoint { month: string; label: string; spending: number; income: number }

export function monthly(txns: Transaction[], year: number): MonthPoint[] {
  const out = Array.from({ length: 12 }, (_, i) => ({
    month: `${year}-${String(i + 1).padStart(2, '0')}`, label: monthName(i, true), spending: 0, income: 0,
  }));
  for (const t of txns) {
    if (!counted(t) || !t.occurred_on_local.startsWith(String(year))) continue;
    const p = out[Number(t.occurred_on_local.slice(5, 7)) - 1];
    if (t.type === 'expense') p.spending += t.amount_minor;
    else if (t.type === 'refund') p.spending -= t.amount_minor;
    else if (t.type === 'income') p.income += t.amount_minor;
  }
  return out;
}

export interface Slice { key: string; name: string; minor: number; share: number; color?: string | null }

function finish(map: Map<string, Slice>, total?: number): Slice[] {
  const rows = [...map.values()].filter((s) => s.minor > 0).sort((a, b) => b.minor - a.minor);
  const sum = total ?? rows.reduce((a, s) => a + s.minor, 0);
  for (const r of rows) r.share = sum > 0 ? r.minor / sum : 0;
  return rows;
}

/**
 * Net spending per category. A refund counts against the category of the expense it refunds when that
 * expense is in the set; otherwise against its own category, or "Uncategorised".
 */
export function byCategory(txns: Transaction[]): Slice[] {
  const expenseCat = new Map<string, Transaction['category']>();
  for (const t of txns) if (t.type === 'expense') expenseCat.set(t.id, t.category);
  const map = new Map<string, Slice>();
  const add = (cat: Transaction['category'], minor: number) => {
    const key = cat?.id ?? 'none';
    const s = map.get(key) ?? { key, name: cat?.name ?? 'Uncategorised', minor: 0, share: 0, color: cat?.color };
    s.minor += minor;
    map.set(key, s);
  };
  for (const t of txns) {
    if (!counted(t)) continue;
    if (t.type === 'expense') add(t.category, t.amount_minor);
    else if (t.type === 'refund') add((t.refund_of_id && expenseCat.get(t.refund_of_id)) || t.category, -t.amount_minor);
  }
  return finish(map);
}

/** Expense amounts grouped by a label (merchant, payment method...). Refunds are not attributed here. */
function groupExpenses(txns: Transaction[], keyOf: (t: Transaction) => string | null | undefined, fallback: string): Slice[] {
  const map = new Map<string, Slice>();
  for (const t of txns) {
    if (!counted(t) || t.type !== 'expense') continue;
    const name = keyOf(t)?.trim() || fallback;
    const key = name.toLowerCase();
    const s = map.get(key) ?? { key, name, minor: 0, share: 0 };
    s.minor += t.amount_minor;
    map.set(key, s);
  }
  return finish(map);
}

export const byMerchant = (txns: Transaction[]) => groupExpenses(txns, (t) => t.merchant ?? t.title, 'Unnamed');
export const byPaymentMethod = (txns: Transaction[]) => groupExpenses(txns, (t) => t.payment_method?.name, 'Not specified');

/** Top N slices plus one "Other" slice for the rest. */
export function topWithOther(slices: Slice[], n: number): Slice[] {
  if (slices.length <= n) return slices;
  const head = slices.slice(0, n);
  const rest = slices.slice(n);
  const minor = rest.reduce((a, s) => a + s.minor, 0);
  const share = rest.reduce((a, s) => a + s.share, 0);
  return [...head, { key: 'other', name: 'Other', minor, share }];
}

export function percentChange(now: number, before: number): number | null {
  if (before <= 0) return null;
  return ((now - before) / before) * 100;
}

// ---------------------------------------------------------------- insights

export interface Insight {
  id: string;
  tone: 'neutral' | 'positive' | 'warning' | 'danger';
  title: string;
  /** The numbers behind the statement, shown under it. */
  detail: string;
  categoryId?: string | null;
}

type Fmt = (minor: number) => string;

/**
 * Deterministic observations from the user's own ledger (not model output), each with its supporting
 * figures. Order: budget problems first, then the biggest category movement, then recent pace.
 */
export function insights(opts: {
  current: Transaction[]; previous: Transaction[]; previousName: string; budgets?: BudgetOverview | null;
  today: string; fmt: Fmt;
}): Insight[] {
  const { current, previous, previousName, budgets, today, fmt } = opts;
  const out: Insight[] = [];

  for (const b of budgets?.categories ?? []) {
    if (b.status === 'ok' || !b.category) continue;
    out.push({
      id: `budget-${b.id}`, tone: b.status === 'over' ? 'danger' : 'warning', categoryId: b.category.id,
      title: b.status === 'over'
        ? `${b.category.name} is over budget by ${fmt(-b.remaining_minor)}.`
        : `${b.category.name} has used ${Math.round(Number(b.percent_used))}% of its budget.`,
      detail: `${fmt(b.spent_minor)} spent of ${fmt(b.amount_minor)} this month.`,
    });
  }
  if (budgets?.overall && budgets.overall.status !== 'ok') {
    const o = budgets.overall;
    out.push({
      id: 'budget-overall', tone: o.status === 'over' ? 'danger' : 'warning',
      title: o.status === 'over' ? `You're ${fmt(-o.remaining_minor)} over your monthly budget.` : `You've used ${Math.round(Number(o.percent_used))}% of your monthly budget.`,
      detail: `${fmt(o.spent_minor)} of ${fmt(o.amount_minor)}.`,
    });
  }

  const now = byCategory(current);
  const before = new Map(byCategory(previous).map((s) => [s.key, s]));
  let best: { s: Slice; pct: number; prev: number } | null = null;
  for (const s of now) {
    const prev = before.get(s.key)?.minor ?? 0;
    const pct = percentChange(s.minor, prev);
    if (pct === null || Math.abs(s.minor - prev) < 1) continue;
    if (!best || Math.abs(s.minor - prev) > Math.abs(best.s.minor - best.prev)) best = { s, pct, prev };
  }
  if (best && Math.abs(best.pct) >= 5) {
    const up = best.pct > 0;
    out.push({
      id: `cat-${best.s.key}`, tone: up ? 'neutral' : 'positive', categoryId: best.s.key === 'none' ? null : best.s.key,
      title: `${best.s.name} spending ${up ? 'increased' : 'decreased'} ${Math.abs(Math.round(best.pct))}% compared with ${previousName}.`,
      detail: `${fmt(best.s.minor)} now vs ${fmt(best.prev)} in ${previousName}.`,
    });
  } else if (now[0]) {
    out.push({
      id: `top-${now[0].key}`, tone: 'neutral', categoryId: now[0].key === 'none' ? null : now[0].key,
      title: `${now[0].name} is where most of your money went.`,
      detail: `${fmt(now[0].minor)}, ${Math.round(now[0].share * 100)}% of spending.`,
    });
  }

  const weekStart = addDays(today, -6);
  const lastSeven = current.filter((t) => t.occurred_on_local >= weekStart && t.occurred_on_local <= today);
  const week = totals(lastSeven);
  if (week.spending > 0) {
    const days = new Set(lastSeven.filter((t) => t.type === 'expense').map((t) => t.occurred_on_local)).size;
    out.push({
      id: 'week', tone: 'neutral',
      title: `You spent ${fmt(week.spending)} in the last 7 days.`,
      detail: `${week.count} entr${week.count === 1 ? 'y' : 'ies'} across ${days} day${days === 1 ? '' : 's'} — about ${fmt(Math.round(week.spending / 7))} a day.`,
    });
  }
  return out.slice(0, 4);
}

/** Plain-language comparison for the Reports header, built from the figures it states. */
export function periodSummary(opts: { current: Transaction[]; previous: Transaction[]; previousName: string; fmt: Fmt }): string | null {
  const { current, previous, previousName, fmt } = opts;
  const a = totals(current);
  const b = totals(previous);
  if (!a.count && !b.count) return null;
  if (!b.count || b.spending <= 0) {
    const top = byCategory(current)[0];
    return `You spent ${fmt(a.spending)} across ${a.count} entries${top ? `, most of it on ${top.name}` : ''}.`;
  }
  const pct = percentChange(a.spending, b.spending)!;
  const dir = pct >= 0 ? 'increased' : 'decreased';
  const before = new Map(byCategory(previous).map((s) => [s.key, s.minor]));
  const movers = byCategory(current)
    .map((s) => ({ name: s.name, delta: s.minor - (before.get(s.key) ?? 0) }))
    .filter((m) => (pct >= 0 ? m.delta > 0 : m.delta < 0))
    .sort((x, y) => Math.abs(y.delta) - Math.abs(x.delta))
    .slice(0, 2)
    .map((m) => m.name);
  const lead = `Your total spending ${dir} by ${Math.abs(Math.round(pct))}% compared with ${previousName} (${fmt(a.spending)} vs ${fmt(b.spending)}).`;
  if (!movers.length) return lead;
  return `${lead} ${movers.join(' and ')} ${movers.length > 1 ? 'contributed' : 'contributed'} most to the ${pct >= 0 ? 'increase' : 'decrease'}.`;
}

// ---------------------------------------------------------------- grouping & export

/** Today / Yesterday / Earlier this week (calendar week) / then one group per date. */
export function dayGroup(day: string, today: string, weekStart: 'monday' | 'sunday' = 'monday'): string {
  if (day === today) return 'Today';
  if (day === addDays(today, -1)) return 'Yesterday';
  if (day >= weekOf(today, weekStart).from && day < today) return 'Earlier this week';
  return day;
}

export function weekdayShort(day: string): string {
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][toDate(day).getUTCDay()];
}

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Neutralise spreadsheet formulas, then quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

export function toCsv(txns: Transaction[]): string {
  const head = ['Date', 'Type', 'Title', 'Merchant', 'Category', 'Account', 'Payment method', 'Amount', 'Currency', 'Status', 'Tags', 'Notes'];
  const rows = txns.map((t) => [
    t.occurred_on_local, t.type, t.display_title, t.merchant, t.category?.name, t.account?.name, t.payment_method?.name,
    t.amount, t.currency, t.status, t.tags.join(' '), t.notes,
  ]);
  return [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
}
