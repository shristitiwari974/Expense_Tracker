/**
 * Reporting periods as inclusive local calendar dates (YYYY-MM-DD), the format the API's
 * date_from / date_to filters use. All maths is done on UTC dates so DST never shifts a day.
 */
export type PeriodKind = 'week' | 'month' | 'year' | 'custom';
export interface Period { kind: PeriodKind; from: string; to: string }

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const SHORT = MONTHS.map((m) => m.slice(0, 3));

export const toDate = (s: string) => new Date(`${s}T00:00:00Z`);
export const iso = (d: Date) => d.toISOString().slice(0, 10);
export function addDays(s: string, n: number): string {
  const d = toDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}
export function daysBetween(from: string, to: string): number {
  return Math.round((toDate(to).getTime() - toDate(from).getTime()) / 86_400_000) + 1;
}

/** Monday-based by default; pass 'sunday' to start weeks on Sunday. */
export function weekOf(today: string, weekStart: 'monday' | 'sunday' = 'monday'): Period {
  const dow = toDate(today).getUTCDay(); // 0 = Sunday
  const back = weekStart === 'sunday' ? dow : (dow + 6) % 7;
  const from = addDays(today, -back);
  return { kind: 'week', from, to: addDays(from, 6) };
}

export function monthOf(today: string): Period {
  const [y, m] = today.split('-').map(Number);
  return { kind: 'month', from: iso(new Date(Date.UTC(y, m - 1, 1))), to: iso(new Date(Date.UTC(y, m, 0))) };
}

export function yearOf(today: string): Period {
  const y = Number(today.slice(0, 4));
  return { kind: 'year', from: `${y}-01-01`, to: `${y}-12-31` };
}

export function periodFor(kind: Exclude<PeriodKind, 'custom'>, today: string, weekStart?: 'monday' | 'sunday'): Period {
  return kind === 'week' ? weekOf(today, weekStart) : kind === 'year' ? yearOf(today) : monthOf(today);
}

/** The same kind of period, `step` periods away (negative = earlier). Custom ranges shift by their length. */
export function shift(p: Period, step: number): Period {
  if (p.kind === 'week') return { kind: 'week', from: addDays(p.from, 7 * step), to: addDays(p.to, 7 * step) };
  if (p.kind === 'month') {
    const [y, m] = p.from.split('-').map(Number);
    return monthOf(iso(new Date(Date.UTC(y, m - 1 + step, 1))));
  }
  if (p.kind === 'year') return yearOf(`${Number(p.from.slice(0, 4)) + step}-01-01`);
  const len = daysBetween(p.from, p.to);
  return { kind: 'custom', from: addDays(p.from, len * step), to: addDays(p.to, len * step) };
}

export function previous(p: Period): Period {
  return shift(p, -1);
}

export function contains(p: Period, day: string): boolean {
  return day >= p.from && day <= p.to;
}

export function label(p: Period): string {
  const f = toDate(p.from);
  const t = toDate(p.to);
  if (p.kind === 'month') return `${MONTHS[f.getUTCMonth()]} ${f.getUTCFullYear()}`;
  if (p.kind === 'year') return String(f.getUTCFullYear());
  const sameYear = f.getUTCFullYear() === t.getUTCFullYear();
  const left = `${f.getUTCDate()} ${SHORT[f.getUTCMonth()]}${sameYear ? '' : ` ${f.getUTCFullYear()}`}`;
  return `${left} – ${t.getUTCDate()} ${SHORT[t.getUTCMonth()]} ${t.getUTCFullYear()}`;
}

/** Short word for the comparison period: "last month", "last week", "2025", or the date range. */
export function previousLabel(p: Period): string {
  if (p.kind === 'month') return MONTHS[toDate(previous(p).from).getUTCMonth()];
  if (p.kind === 'week') return 'last week';
  if (p.kind === 'year') return String(Number(p.from.slice(0, 4)) - 1);
  return 'the previous period';
}

export function shortDay(day: string): string {
  const d = toDate(day);
  return `${d.getUTCDate()} ${SHORT[d.getUTCMonth()]}`;
}

export function monthName(index: number, short = false): string {
  return short ? SHORT[index] : MONTHS[index];
}

/** "2026-12" for the budgets API. */
export function monthKey(day: string): string {
  return day.slice(0, 7);
}

export function greeting(now = new Date()): string {
  const h = now.getHours();
  return h < 5 ? 'Good evening' : h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
}
