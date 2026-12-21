import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { budgets, transactions } from '@/api/endpoints';
import type { Transaction } from '@/api/types';
import { useDisplayPrefs } from '@/data';

/** Hard cap on rows pulled for charts in one range (100 per page). Totals always come from the server. */
const MAX_PAGES = 20;

export interface RangeData { items: Transaction[]; truncated: boolean }

/**
 * Every completed and pending entry in [from, to] in the user's currency, for charts and breakdowns.
 * Paginates the normal list endpoint; `truncated` is set if the cap was hit so the UI can say so.
 */
export function useRange(from: string, to: string, opts: { enabled?: boolean } = {}) {
  const { currency } = useDisplayPrefs();
  return useQuery<RangeData>({
    queryKey: ['transactions', 'range', from, to, currency],
    enabled: opts.enabled ?? true,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    queryFn: async () => {
      const items: Transaction[] = [];
      let cursor: string | null = null;
      for (let i = 0; i < MAX_PAGES; i++) {
        const page = await transactions.list({ date_from: from, date_to: to, currency, sort: 'date_desc' }, cursor, 100);
        items.push(...page.items);
        cursor = page.next_cursor;
        if (!cursor) return { items, truncated: false };
      }
      return { items, truncated: true };
    },
  });
}

export function useSummary(from: string, to: string) {
  const { currency } = useDisplayPrefs();
  return useQuery({
    queryKey: ['summary', from, to, currency],
    queryFn: () => transactions.summary(from, to, currency),
    placeholderData: keepPreviousData,
  });
}

/** Budgets for a month ("YYYY-MM"). */
export function useBudgets(month: string) {
  const { currency } = useDisplayPrefs();
  return useQuery({
    queryKey: ['budgets', month, currency],
    queryFn: () => budgets.overview(month, currency),
    placeholderData: keepPreviousData,
    retry: false,
  });
}
