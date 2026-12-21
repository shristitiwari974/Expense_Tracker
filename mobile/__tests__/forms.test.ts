import { buildPayload, clean, diffPatch, type EntryForm, formFromPayload, parseTags } from '../src/forms';
import { dayLabel, formatDate, monthRange, todayIn } from '../src/format';

const base: EntryForm = {
  kind: 'expense', amount: '250.50', currency: 'INR', title: 'Lunch', merchant: '', categoryId: 'sys-exp-food', accountId: 'a1',
  toAccountId: null, paymentMethodId: null, refundOfId: null, date: '2026-12-20', time: '13:05', notes: '', tags: '',
};

describe('buildPayload', () => {
  it('expense: decimal string amount, no float, optional fields omitted', () => {
    const r = buildPayload(base);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draftKind).toBe('transaction');
    const p = clean(r.payload);
    expect(p).toMatchObject({ type: 'expense', amount: '250.50', currency: 'INR', title: 'Lunch', category_id: 'sys-exp-food', account_id: 'a1' });
    expect(typeof p.amount).toBe('string');
    expect(p).not.toHaveProperty('merchant');
    expect(String(p.occurred_at)).toMatch(/^2026-12-20T13:05:00[+-]\d{2}:\d{2}$/);
  });

  it('transfer: two distinct accounts required, no category', () => {
    const same = buildPayload({ ...base, kind: 'transfer', toAccountId: 'a1' });
    expect(same.ok).toBe(false);
    expect(!same.ok && same.errors.toAccountId).toBeTruthy();
    const missing = buildPayload({ ...base, kind: 'transfer', accountId: null });
    expect(!missing.ok && missing.errors.accountId).toBeTruthy();
    const ok = buildPayload({ ...base, kind: 'transfer', toAccountId: 'a2' });
    expect(ok.ok && ok.draftKind).toBe('transfer');
    expect(ok.ok && clean(ok.payload)).toMatchObject({ from_account_id: 'a1', to_account_id: 'a2' });
    expect(ok.ok && ok.payload).not.toHaveProperty('category_id');
  });

  it('refund keeps the link to the original expense', () => {
    const r = buildPayload({ ...base, kind: 'refund', refundOfId: 'orig' });
    expect(r.ok && r.draftKind).toBe('refund');
    expect(r.ok && r.payload.refund_of_id).toBe('orig');
  });

  it.each([
    [{ amount: '' }, 'amount'], [{ amount: '1.001' }, 'amount'], [{ date: '20/12/2026' }, 'date'], [{ time: '25:00' }, 'time'],
  ])('rejects %p', (over, field) => {
    const r = buildPayload({ ...base, ...over });
    expect(!r.ok && r.errors[field]).toBeTruthy();
  });

  it('round-trips through a stored draft payload', () => {
    const r = buildPayload({ ...base, tags: 'Work, #trip' });
    if (!r.ok) throw new Error('expected ok');
    const back = formFromPayload(r.draftKind, r.payload);
    expect(back).toMatchObject({ kind: 'expense', amount: '250.50', categoryId: 'sys-exp-food', date: '2026-12-20', time: '13:05', tags: 'work, trip' });
  });
});

describe('helpers', () => {
  it('parseTags lowercases, dedupes, strips #', () => {
    expect(parseTags('Work, #trip, work,, ')).toEqual(['work', 'trip']);
  });
  it('diffPatch sends only changes and null for cleared fields', () => {
    expect(diffPatch({ title: 'A', merchant: 'M', tags: ['x'] }, { title: 'A', merchant: undefined, tags: ['x', 'y'] }))
      .toEqual({ merchant: null, tags: ['x', 'y'] });
  });
  it('formats dates per preference', () => {
    expect(formatDate('2026-12-05')).toBe('05/12/2026');
    expect(formatDate('2026-12-05', 'MM/DD/YYYY')).toBe('12/05/2026');
    expect(formatDate('2026-12-05', 'DD MMM YYYY')).toBe('05 Dec 2026');
  });
  it('labels today / yesterday, including across months', () => {
    expect(dayLabel('2026-12-20', '2026-12-20')).toBe('Today');
    expect(dayLabel('2026-11-30', '2026-12-01')).toBe('Yesterday');
    expect(dayLabel('2026-11-29', '2026-12-01')).toBe('29/11/2026');
  });
  it('month ranges handle year boundaries and leap years', () => {
    expect(monthRange('2026-12-20')).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    expect(monthRange('2026-01-10', -1)).toEqual({ from: '2025-12-01', to: '2025-12-31' });
    expect(monthRange('2028-03-01', -1)).toEqual({ from: '2028-02-01', to: '2028-02-29' });
  });
  it('computes today in the user timezone, not the device one', () => {
    const instant = new Date('2026-12-20T20:00:00Z'); // already 21 Dec in India
    expect(todayIn('Asia/Kolkata', instant)).toBe('2026-12-21');
    expect(todayIn('America/New_York', instant)).toBe('2026-12-20');
  });
});
