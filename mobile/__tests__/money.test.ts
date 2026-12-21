import { checkAmount, formatMinor, MAX_MINOR, minorToInput } from '../src/money';

describe('checkAmount — exact decimal → minor units, never floats', () => {
  it.each([
    ['100', 'INR', 10000, '100.00'],
    ['250.50', 'INR', 25050, '250.50'],
    ['1,000', 'INR', 100000, '1000.00'],
    ['0.01', 'INR', 1, '0.01'],
    ['0.1', 'INR', 10, '0.10'],
    ['19.990', 'INR', 1999, '19.99'], // trailing zero beyond precision is not a value change
    ['007.5', 'USD', 750, '7.50'],
    ['1500', 'JPY', 1500, '1500'],
    ['1.234', 'KWD', 1234, '1.234'],
  ])('%s %s → %d', (input, cur, minor, normalized) => {
    expect(checkAmount(input, cur)).toEqual({ ok: true, minor, normalized });
  });

  it('classic float trap: 0.1 + 0.2 style inputs stay exact', () => {
    const r = checkAmount('1234567.89', 'INR');
    expect(r.ok && r.minor).toBe(123456789);
  });

  it.each([
    ['', 'INR'], ['abc', 'INR'], ['-5', 'INR'], ['1e3', 'INR'], ['10.5.5', 'INR'], ['0', 'INR'], ['0.00', 'INR'],
    ['1.005', 'INR'], // would need rounding → rejected, never silently rounded
    ['1.5', 'JPY'], ['１００', 'INR'], [' 12 34', 'INR'], ['Infinity', 'INR'], ['NaN', 'INR'],
  ])('rejects %p (%s)', (input, cur) => {
    expect(checkAmount(input, cur).ok).toBe(false);
  });

  it('enforces the maximum and avoids 2^53 overflow', () => {
    expect(checkAmount('9999999999999.99', 'INR')).toEqual({ ok: true, minor: MAX_MINOR, normalized: '9999999999999.99' });
    expect(checkAmount('10000000000000.00', 'INR').ok).toBe(false);
    expect(checkAmount('99999999999999999', 'INR').ok).toBe(false);
    expect(Number.isSafeInteger(MAX_MINOR)).toBe(true);
  });

  it('rejects unsupported currencies', () => {
    expect(() => checkAmount('1', 'XXX')).toThrow();
  });
});

describe('formatMinor', () => {
  it('uses Indian grouping by default', () => {
    expect(formatMinor(10000000, 'INR')).toBe('₹1,00,000.00');
    expect(formatMinor(123456789, 'INR')).toBe('₹12,34,567.89');
    expect(formatMinor(5, 'INR')).toBe('₹0.05');
  });
  it('supports international grouping and zero/three-decimal currencies', () => {
    expect(formatMinor(10000000, 'INR', 'international')).toBe('₹100,000.00');
    expect(formatMinor(1500, 'JPY', 'international')).toBe('¥1,500');
    expect(formatMinor(1234, 'KWD')).toBe('KWD 1.234');
  });
  it('signs and negatives', () => {
    expect(formatMinor(-2550, 'USD', 'international')).toBe('−$25.50');
    expect(formatMinor(2550, 'USD', 'international', { sign: true })).toBe('+$25.50');
  });
  it('refuses non-integers', () => {
    expect(() => formatMinor(1.5, 'INR')).toThrow();
  });
});

describe('minorToInput round-trips through checkAmount', () => {
  it.each([[1, 'INR'], [25050, 'INR'], [MAX_MINOR, 'INR'], [1500, 'JPY'], [1, 'KWD']])('%d %s', (minor, cur) => {
    const r = checkAmount(minorToInput(minor, cur), cur);
    expect(r.ok && r.minor).toBe(minor);
  });
});
