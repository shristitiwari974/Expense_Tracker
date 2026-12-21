import type { Transaction } from '../api/types';
import { byCategory, byMerchant, daily, dayGroup, insights, monthly, periodSummary, toCsv, topWithOther, totals } from '../lib/analytics';
import { daysBetween, label, monthOf, previous, shift, weekOf, yearOf } from '../lib/period';

let n = 0;
function tx(p: Partial<Transaction> & { type: Transaction['type']; amount_minor: number; occurred_on_local: string }): Transaction {
  n += 1;
  return {
    id: `t${n}`, amount: String(p.amount_minor / 100), currency: 'INR', title: null, display_title: p.display_title ?? `Entry ${n}`,
    category: null, merchant: null, description: null, occurred_at: `${p.occurred_on_local}T12:00:00+05:30`, payment_method: null,
    account: null, counter_account: null, refund_of_id: null, refunded_minor: 0, refundable_minor: 0, notes: null, tags: [],
    attachment_ref: null, source: 'manual', status: 'completed', recurring_id: null, is_deleted: false,
    created_at: '', updated_at: '', version: 1, ...p,
  } as Transaction;
}
const food = { id: 'food', name: 'Food & Dining', color: '#f00' };
const travel = { id: 'travel', name: 'Travel', color: '#0f0' };
const fmt = (m: number) => `₹${m / 100}`;

describe('period', () => {
  it('month, previous month and labels', () => {
    expect(monthOf('2026-12-21')).toEqual({ kind: 'month', from: '2026-12-01', to: '2026-12-31' });
    expect(previous(monthOf('2026-03-15'))).toEqual({ kind: 'month', from: '2026-02-01', to: '2026-02-28' });
    expect(shift(monthOf('2026-12-05'), 1).from).toBe('2027-01-01');
    expect(label(monthOf('2026-12-21'))).toBe('December 2026');
  });
  it('weeks start on Monday or Sunday', () => {
    expect(weekOf('2026-12-21')).toEqual({ kind: 'week', from: '2026-12-21', to: '2026-12-27' }); // a Monday
    expect(weekOf('2026-12-20').from).toBe('2026-12-14'); // Sunday belongs to the previous Monday week
    expect(weekOf('2026-12-20', 'sunday').from).toBe('2026-12-20');
  });
  it('years and custom ranges', () => {
    expect(yearOf('2026-06-01')).toEqual({ kind: 'year', from: '2026-01-01', to: '2026-12-31' });
    expect(daysBetween('2026-12-01', '2026-12-31')).toBe(31);
    expect(previous({ kind: 'custom', from: '2026-12-11', to: '2026-12-20' })).toEqual({ kind: 'custom', from: '2026-12-01', to: '2026-12-10' });
  });
});

describe('analytics', () => {
  const dinner = tx({ type: 'expense', amount_minor: 45000, occurred_on_local: '2026-12-20', category: food, merchant: 'Barbeque' });
  const cab = tx({ type: 'expense', amount_minor: 20000, occurred_on_local: '2026-12-20', category: travel, merchant: 'Uber' });
  const refund = tx({ type: 'refund', amount_minor: 5000, occurred_on_local: '2026-12-21', refund_of_id: dinner.id });
  const salary = tx({ type: 'income', amount_minor: 4500000, occurred_on_local: '2026-12-01' });
  const transfer = tx({ type: 'transfer', amount_minor: 100000, occurred_on_local: '2026-12-02' });
  const pending = tx({ type: 'expense', amount_minor: 99900, occurred_on_local: '2026-12-03', status: 'pending' });
  const deleted = tx({ type: 'expense', amount_minor: 77700, occurred_on_local: '2026-12-03', is_deleted: true });
  const all = [dinner, cab, refund, salary, transfer, pending, deleted];

  it('totals follow ledger rules (refunds net, transfers/pending/deleted ignored)', () => {
    expect(totals(all)).toEqual({ expense: 65000, refund: 5000, income: 4500000, spending: 60000, net: 4440000, count: 4 });
  });
  it('daily series has every day and a running total', () => {
    const d = daily(all, '2026-12-19', '2026-12-21');
    expect(d.map((x) => x.spending)).toEqual([0, 65000, -5000]);
    expect(d.map((x) => x.cumulative)).toEqual([0, 65000, 60000]);
  });
  it('monthly buckets', () => {
    const m = monthly(all, 2026);
    expect(m[11]).toMatchObject({ month: '2026-12', spending: 60000, income: 4500000 });
    expect(m[0].spending).toBe(0);
  });
  it('refunds count against the category of the expense they refund', () => {
    const c = byCategory(all);
    expect(c.map((x) => [x.name, x.minor])).toEqual([['Food & Dining', 40000], ['Travel', 20000]]);
    expect(c[0].share).toBeCloseTo(40000 / 60000);
  });
  it('merchants and top-N with Other', () => {
    expect(byMerchant(all).map((x) => x.name)).toEqual(['Barbeque', 'Uber']);
    const t = topWithOther(byCategory(all), 1);
    expect(t.map((x) => [x.name, x.minor])).toEqual([['Food & Dining', 40000], ['Other', 20000]]);
  });
  it('groups days as Today / Yesterday / Earlier this week / date', () => {
    expect(dayGroup('2026-12-21', '2026-12-21')).toBe('Today');
    expect(dayGroup('2026-12-20', '2026-12-21')).toBe('Yesterday');
    expect(dayGroup('2026-12-17', '2026-12-21')).toBe('2026-12-17'); // 21st is a Monday: the 17th was last week
    expect(dayGroup('2026-12-21', '2026-12-24')).toBe('Earlier this week');
    expect(dayGroup('2026-12-01', '2026-12-21')).toBe('2026-12-01');
  });
  it('insights state their supporting figures', () => {
    const prevFood = tx({ type: 'expense', amount_minor: 20000, occurred_on_local: '2026-11-10', category: food });
    const out = insights({ current: all, previous: [prevFood], previousName: 'November', budgets: null, today: '2026-12-21', fmt });
    expect(out[0].title).toBe('Food & Dining spending increased 100% compared with November.');
    expect(out[0].detail).toBe('₹400 now vs ₹200 in November.');
    expect(out.find((i) => i.id === 'week')?.title).toBe('You spent ₹600 in the last 7 days.');
  });
  it('budget warnings come first', () => {
    const budgets = {
      month: '2026-12', currency: 'INR', date_from: '2026-12-01', date_to: '2026-12-31', overall: null, total_spent_minor: 60000,
      categories: [{ id: 'b1', category: { ...food, icon: null }, amount_minor: 45000, amount: '450.00', currency: 'INR', spent_minor: 40000,
        remaining_minor: 5000, percent_used: '88.9', status: 'warning' as const, version: 1, created_at: '', updated_at: '' }],
    };
    const out = insights({ current: all, previous: [], previousName: 'November', budgets, today: '2026-12-21', fmt });
    expect(out[0]).toMatchObject({ tone: 'warning', title: 'Food & Dining has used 89% of its budget.' });
  });
  it('period summary compares with the previous period', () => {
    const before = [tx({ type: 'expense', amount_minor: 50000, occurred_on_local: '2026-11-10', category: travel })];
    expect(periodSummary({ current: all, previous: before, previousName: 'November', fmt }))
      .toBe('Your total spending increased by 20% compared with November (₹600 vs ₹500). Food & Dining contributed most to the increase.');
    expect(periodSummary({ current: [], previous: [], previousName: 'November', fmt })).toBeNull();
  });
  it('CSV quotes cells and neutralises formulas', () => {
    const csv = toCsv([tx({ type: 'expense', amount_minor: 100, occurred_on_local: '2026-12-01', display_title: '=HYPERLINK("x")', notes: 'a "b"' })]);
    const row = csv.split('\r\n')[1];
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
    expect(row).toContain('"a ""b"""');
  });
});
