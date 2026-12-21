import { ApiError } from './api/client';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Format a local calendar date (YYYY-MM-DD) per the user's date_format preference. */
export function formatDate(isoDate: string, pref = 'DD/MM/YYYY'): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-');
  switch (pref) {
    case 'MM/DD/YYYY': return `${m}/${d}/${y}`;
    case 'YYYY-MM-DD': return `${y}-${m}-${d}`;
    case 'DD MMM YYYY': return `${d} ${MONTHS[Number(m) - 1]} ${y}`;
    default: return `${d}/${m}/${y}`;
  }
}

/** "Today" / "Yesterday" / formatted date, for Activity section headers. */
export function dayLabel(isoDate: string, today: string, pref?: string): string {
  if (isoDate === today) return 'Today';
  const t = new Date(`${today}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() - 1);
  if (isoDate === t.toISOString().slice(0, 10)) return 'Yesterday';
  return formatDate(isoDate, pref);
}

/** Today's date in a given IANA timezone, as YYYY-MM-DD. */
export function todayIn(tz: string, now = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
    return parts.slice(0, 10);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function monthRange(today: string, offset = 0): { from: string; to: string } {
  const [y, m] = today.split('-').map(Number);
  const start = new Date(Date.UTC(y, m - 1 + offset, 1));
  const end = new Date(Date.UTC(y, m + offset, 0));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

/** Local wall-clock date + time → ISO string with the device's current offset (the API requires an offset). */
export function localDateTimeToIso(date: string, time = '12:00'): string {
  const d = new Date(`${date}T${time}:00`);
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const mm = String(Math.abs(off) % 60).padStart(2, '0');
  return `${date}T${time}:00${sign}${hh}:${mm}`;
}

export function nowIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return localDateTimeToIso(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, `${pad(d.getHours())}:${pad(d.getMinutes())}`);
}

export function errorMessage(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  return 'Something went wrong. Please try again.';
}

export const ACCOUNT_TYPE_LABELS: Record<string, string> = {
  cash: 'Cash', savings_bank: 'Savings bank', current_account: 'Current account', credit_card: 'Credit card',
  debit_card: 'Debit card', digital_wallet: 'Digital wallet', upi: 'UPI', custom: 'Custom',
};
export const PAYMENT_KIND_LABELS: Record<string, string> = {
  cash: 'Cash', upi: 'UPI', debit_card: 'Debit card', credit_card: 'Credit card', net_banking: 'Net banking',
  wallet: 'Wallet', cheque: 'Cheque', bank_transfer: 'Bank transfer', other: 'Other',
};
