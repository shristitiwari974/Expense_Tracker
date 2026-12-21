/**
 * Exact money helpers. Amounts travel to the API as decimal STRINGS and come back as integer minor
 * units (`amount_minor`, always < 2^53 so JS numbers hold them exactly). No floating-point arithmetic
 * is ever applied to money here: parsing and formatting are pure string/integer operations.
 */

export const CURRENCY_EXPONENTS: Record<string, number> = {
  INR: 2, USD: 2, EUR: 2, GBP: 2, AED: 2, SGD: 2, AUD: 2, CAD: 2, CHF: 2, CNY: 2, HKD: 2, NZD: 2,
  SAR: 2, QAR: 2, LKR: 2, NPR: 2, BDT: 2, PKR: 2, THB: 2, MYR: 2, ZAR: 2, SEK: 2, NOK: 2, DKK: 2,
  JPY: 0, KRW: 0, IDR: 2, VND: 0, KWD: 3, BHD: 3, OMR: 3,
};
export const CURRENCIES = Object.keys(CURRENCY_EXPONENTS);

const SYMBOLS: Record<string, string> = { INR: '₹', USD: '$', EUR: '€', GBP: '£', JPY: '¥' };
export const MAX_MINOR = 999_999_999_999_999;

export type NumberFormat = 'indian' | 'international';

export function exponent(currency: string): number {
  const e = CURRENCY_EXPONENTS[currency];
  if (e === undefined) throw new Error(`Unsupported currency ${currency}`);
  return e;
}

export type AmountCheck = { ok: true; normalized: string; minor: number } | { ok: false; error: string };

/** Validate what the user typed. Returns the canonical decimal string to send to the API. */
export function checkAmount(input: string, currency: string): AmountCheck {
  const text = input.trim().replace(/,/g, '');
  if (!text) return { ok: false, error: 'Enter an amount' };
  const m = /^([0-9]{1,16})(?:\.([0-9]*))?$/.exec(text);
  if (!m) return { ok: false, error: 'Use digits and an optional decimal point' };
  const exp = exponent(currency);
  let frac = m[2] ?? '';
  if (frac.length > exp) {
    if (/[1-9]/.test(frac.slice(exp))) {
      return { ok: false, error: exp === 0 ? `${currency} has no decimal places` : `${currency} allows ${exp} decimal places` };
    }
    frac = frac.slice(0, exp);
  }
  const intPart = m[1].replace(/^0+(?=\d)/, '');
  const minorStr = (intPart + frac.padEnd(exp, '0')).replace(/^0+(?=\d)/, '');
  if (minorStr.length > 16) return { ok: false, error: 'Amount is too large' };
  const minor = Number(minorStr); // integer string, < 2^53 by length check below
  if (minor <= 0) return { ok: false, error: 'Amount must be more than zero' };
  if (minor > MAX_MINOR) return { ok: false, error: 'Amount is too large' };
  const normalized = exp === 0 ? intPart : `${intPart}.${frac.padEnd(exp, '0')}`;
  return { ok: true, normalized, minor };
}

function group(intDigits: string, style: NumberFormat): string {
  if (intDigits.length <= 3) return intDigits;
  if (style === 'international') return intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const last3 = intDigits.slice(-3);
  const rest = intDigits.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${rest},${last3}`;
}

/** Format integer minor units for display, e.g. 10000000 INR (indian) → "₹1,00,000.00". */
export function formatMinor(minor: number, currency: string, style: NumberFormat = 'indian',
  opts: { sign?: boolean; symbol?: boolean } = {}): string {
  if (!Number.isSafeInteger(minor)) throw new Error('amount must be a safe integer');
  const exp = exponent(currency);
  const neg = minor < 0;
  const digits = String(Math.abs(minor)).padStart(exp + 1, '0');
  const intPart = exp ? digits.slice(0, -exp) : digits;
  const frac = exp ? '.' + digits.slice(-exp) : '';
  const sym = opts.symbol === false ? '' : (SYMBOLS[currency] ?? `${currency} `);
  const sign = neg ? '−' : opts.sign ? '+' : '';
  return `${sign}${sym}${group(intPart, style)}${frac}`;
}

/** Minor units → plain decimal string as the API expects (for editing an existing amount). */
export function minorToInput(minor: number, currency: string): string {
  const exp = exponent(currency);
  const digits = String(minor).padStart(exp + 1, '0');
  return exp ? `${digits.slice(0, -exp)}.${digits.slice(-exp)}` : digits;
}
