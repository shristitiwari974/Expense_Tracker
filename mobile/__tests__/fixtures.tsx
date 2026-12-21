import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import type { Account, Category, Transaction } from '../src/api/types';

export const ACCOUNTS: Account[] = [
  { id: 'a1', name: 'HDFC Savings', type: 'savings_bank', custom_type_label: null, currency: 'INR', institution_name: null, last4: null,
    color: null, icon: null, notes: null, sort_order: 0, is_active: true, is_default: true, version: 1 },
  { id: 'a2', name: 'Paytm Wallet', type: 'digital_wallet', custom_type_label: null, currency: 'INR', institution_name: null, last4: null,
    color: null, icon: null, notes: null, sort_order: 1, is_active: true, is_default: false, version: 1 },
];

export const CATEGORIES: Category[] = [
  { id: 'sys-exp-food', kind: 'expense', name: 'Food & Dining', icon: null, color: null, sort_order: 0, is_system: true, is_archived: false, version: 1 },
  { id: 'sys-exp-groceries', kind: 'expense', name: 'Groceries', icon: null, color: null, sort_order: 1, is_system: true, is_archived: false, version: 1 },
];

export function txn(over: Partial<Transaction> = {}): Transaction {
  return {
    id: 't1', type: 'expense', amount_minor: 25050, amount: '250.50', currency: 'INR', title: 'Lunch', display_title: 'Lunch',
    category: { id: 'sys-exp-food', name: 'Food & Dining' }, merchant: null, description: null, occurred_at: '2026-12-20T07:30:00Z',
    occurred_on_local: '2026-12-20', payment_method: null, account: { id: 'a1', name: 'HDFC Savings' }, counter_account: null,
    refund_of_id: null, refunded_minor: 0, refundable_minor: 25050, notes: null, tags: [], attachment_ref: null, source: 'manual',
    status: 'completed', recurring_id: null, is_deleted: false, created_at: '2026-12-20T07:30:00Z', updated_at: '2026-12-20T07:30:00Z',
    version: 1, ...over,
  };
}

export function withQuery(ui: React.ReactElement): React.ReactElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } } });
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}
