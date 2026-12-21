import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useSearchParams } from 'react-router-dom';
import { formatMinor } from '@/money';
import { todayIn } from '@/format';
import { useDisplayPrefs } from '@/data';

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback((cb: () => void) => {
    const m = window.matchMedia(query);
    m.addEventListener('change', cb);
    return () => m.removeEventListener('change', cb);
  }, [query]);
  return useSyncExternalStore(subscribe, () => window.matchMedia(query).matches, () => false);
}

/** Below the md breakpoint the app uses bottom sheets and the bottom tab bar. */
export const useIsMobile = () => !useMediaQuery('(min-width: 768px)');
export const useReducedMotion = () => useMediaQuery('(prefers-reduced-motion: reduce)');

/** Today in the user's timezone; re-evaluated every minute so a tab left open past midnight moves on. */
export function useToday(): string {
  const { timezone } = useDisplayPrefs();
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return useMemo(() => todayIn(timezone, now), [timezone, now]);
}

/** Money formatter bound to the user's currency and number format. */
export function useMoney() {
  const { currency, format } = useDisplayPrefs();
  return useCallback(
    (minor: number, opts: { currency?: string; sign?: boolean; compact?: boolean } = {}) => {
      const cur = opts.currency ?? currency;
      if (opts.compact) return compact(minor, cur, format);
      return formatMinor(minor, cur, format, { sign: opts.sign });
    },
    [currency, format],
  );
}

/** Short axis labels: ₹1.2k, ₹3.4L / ₹3.4M. Display only; never used for totals. */
function compact(minor: number, currency: string, format: 'indian' | 'international'): string {
  const full = formatMinor(0, currency, format);
  const symbol = full.replace(/[\d.,\s−+]/g, '') || '';
  const major = minor / 100;
  const abs = Math.abs(major);
  const sign = major < 0 ? '−' : '';
  const units: [number, string][] = format === 'indian'
    ? [[1e7, 'Cr'], [1e5, 'L'], [1e3, 'k']]
    : [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']];
  for (const [n, u] of units) if (abs >= n) return `${sign}${symbol}${trim(abs / n)}${u}`;
  return `${sign}${symbol}${Math.round(abs)}`;
}
const trim = (n: number) => (n >= 100 ? Math.round(n).toString() : n.toFixed(1).replace(/\.0$/, ''));

/**
 * Overlay state kept in the URL (?txn=…, ?new=expense, ?edit=…) so the browser Back button closes
 * drawers and a transaction can be linked to, without leaving the current section.
 */
const OVERLAY_KEYS = ['txn', 'new', 'edit', 'refundOf'];

export function useOverlay() {
  const [params, setParams] = useSearchParams();
  const open = useCallback((key: string, value: string, extra: Record<string, string> = {}) => {
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const k of OVERLAY_KEYS) n.delete(k);
      n.set(key, value);
      for (const [k, v] of Object.entries(extra)) n.set(k, v);
      return n;
    });
  }, [setParams]);
  const close = useCallback((...keys: string[]) => {
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const k of keys.length ? keys : OVERLAY_KEYS) n.delete(k);
      return n;
    }, { replace: true });
  }, [setParams]);
  return { params, open, close };
}
