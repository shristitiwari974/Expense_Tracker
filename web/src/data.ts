import { useQuery } from '@tanstack/react-query';
import { accounts, categories, paymentMethods, recurring } from './api/endpoints';
import { useAuth } from './auth/AuthProvider';
import type { NumberFormat } from './money';

export const qk = {
  accounts: ['accounts'] as const,
  categories: (kind?: string, archived?: boolean) => ['categories', kind ?? 'all', !!archived] as const,
  paymentMethods: ['payment-methods'] as const,
  txns: (filters: unknown) => ['transactions', filters] as const,
  txn: (id: string) => ['transaction', id] as const,
  audit: (id: string) => ['audit', id] as const,
  summary: (from?: string, to?: string, cur?: string) => ['summary', from, to, cur] as const,
  recurring: ['recurring'] as const,
  sessions: ['sessions'] as const,
};

export const useAccounts = () => useQuery({ queryKey: qk.accounts, queryFn: accounts.list });
export const useCategories = (kind?: 'expense' | 'income', includeArchived = false) =>
  useQuery({ queryKey: qk.categories(kind, includeArchived), queryFn: () => categories.list(kind, includeArchived) });
export const usePaymentMethods = () => useQuery({ queryKey: qk.paymentMethods, queryFn: paymentMethods.list });
export const useRecurring = () => useQuery({ queryKey: qk.recurring, queryFn: recurring.list });

/** Display preferences from Module 1, with safe defaults before they load. */
export function useDisplayPrefs(): { currency: string; format: NumberFormat; dateFormat: string; timezone: string } {
  const { prefs } = useAuth();
  return {
    currency: prefs?.currency ?? 'INR',
    format: prefs?.number_format ?? 'indian',
    dateFormat: prefs?.date_format ?? 'DD/MM/YYYY',
    timezone: prefs?.timezone ?? 'Asia/Kolkata',
  };
}
