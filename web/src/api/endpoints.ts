import { api, request } from './client';
import { AI_REQUEST_TIMEOUT_MS } from '../config';
import type {
  AiActionResult, AiChatResult, Account, BudgetOverview, BudgetStatus, ExtractInput, Extraction, AuditEntry, Category, Duplicate, Page, PaymentMethod, Preferences, Profile, Recurring, RefundInput,
  Session, Summary, Transaction, TransactionDetail, TransactionInput, TransferInput, WriteResult,
} from './types';
import type { Tokens } from '../auth/tokenStore';

type Msg = { message: string };

export const auth = {
  register: (b: { email: string; password: string; display_name: string; currency?: string; timezone?: string }) =>
    request<Msg>('POST', '/auth/register', { body: b, auth: false }),
  verifyEmail: (token: string) => request<Msg>('POST', '/auth/verify-email', { body: { token }, auth: false }),
  resendVerification: (email: string) => request<Msg>('POST', '/auth/resend-verification', { body: { email }, auth: false }),
  login: (b: { email: string; password: string; device_name?: string; platform?: string }) =>
    request<Tokens>('POST', '/auth/login', { body: b, auth: false }),
  logout: () => api.post<void>('/auth/logout'),
  forgotPassword: (email: string) => request<Msg>('POST', '/auth/forgot-password', { body: { email }, auth: false }),
  resetPassword: (token: string, new_password: string) =>
    request<Msg>('POST', '/auth/reset-password', { body: { token, new_password }, auth: false }),
  changePassword: (current_password: string, new_password: string) =>
    api.post<Msg>('/auth/change-password', { current_password, new_password }),
  reauthenticate: (password: string) => api.post<{ valid_for_seconds: number }>('/auth/reauthenticate', { password }),
  sessions: () => api.get<Session[]>('/auth/sessions'),
  revokeSession: (id: string) => api.del<void>(`/auth/sessions/${encodeURIComponent(id)}`),
  revokeOthers: () => api.del<Msg>('/auth/sessions'),
};

export const users = {
  me: () => api.get<Profile>('/users/me'),
  updateMe: (b: Partial<{ display_name: string; full_name: string | null; onboarding_completed: true }>) => api.patch<Profile>('/users/me', b),
  preferences: () => api.get<Preferences>('/users/me/preferences'),
  updatePreferences: (b: Record<string, unknown>) => api.patch<Preferences>('/users/me/preferences', b),
  exportData: () => request<string>('GET', '/users/me/export', { raw: true }),
  requestDeletion: (password: string) => api.post<{ confirmation_token: string; confirm_phrase: string; scope: string[];
    retention_notice: string; expires_at: string }>('/users/me/deletion-request', { password }),
  confirmDeletion: (confirmation_token: string, confirm_phrase: string) =>
    api.post<{ retention_notice: string }>('/users/me/deletion-request/confirm', { confirmation_token, confirm_phrase }),
};

const id = (s: string) => encodeURIComponent(s);

export const accounts = {
  list: () => api.get<Account[]>('/accounts'),
  create: (b: Record<string, unknown>) => api.post<Account>('/accounts', b),
  update: (accountId: string, b: Record<string, unknown>) => api.patch<Account>(`/accounts/${id(accountId)}`, b),
  deactivate: (accountId: string) => api.post<Account>(`/accounts/${id(accountId)}/deactivate`),
  reactivate: (accountId: string) => api.post<Account>(`/accounts/${id(accountId)}/reactivate`),
};

export const categories = {
  list: (kind?: 'expense' | 'income', include_archived = false) => api.get<Category[]>('/categories', { kind, include_archived }),
  create: (b: { kind: string; name: string; color?: string; icon?: string }) => api.post<Category>('/categories', b),
  update: (cid: string, b: Record<string, unknown>) => api.patch<Category>(`/categories/${id(cid)}`, b),
  archive: (cid: string) => api.post<Category>(`/categories/${id(cid)}/archive`),
  restore: (cid: string) => api.post<Category>(`/categories/${id(cid)}/restore`),
};

export const paymentMethods = {
  list: () => api.get<PaymentMethod[]>('/payment-methods'),
  create: (b: { name: string; kind: string; account_id?: string }) => api.post<PaymentMethod>('/payment-methods', b),
  update: (pid: string, b: Record<string, unknown>) => api.patch<PaymentMethod>(`/payment-methods/${id(pid)}`, b),
  deactivate: (pid: string) => api.post<PaymentMethod>(`/payment-methods/${id(pid)}/deactivate`),
  reactivate: (pid: string) => api.post<PaymentMethod>(`/payment-methods/${id(pid)}/reactivate`),
};

export type TxnFilters = Partial<{
  q: string; type: string[]; category_id: string[]; account_id: string[]; payment_method_id: string[]; currency: string;
  status: string[]; merchant: string; tag: string; date_from: string; date_to: string; min_amount: string; max_amount: string;
  sort: 'date_desc' | 'date_asc' | 'amount_desc' | 'amount_asc';
}>;

export const transactions = {
  list: (f: TxnFilters, cursor?: string | null, limit = 30) =>
    api.get<Page<Transaction>>('/transactions', { ...f, cursor: cursor ?? undefined, limit }),
  summary: (date_from?: string, date_to?: string, currency?: string) =>
    api.get<Summary>('/transactions/summary', { date_from, date_to, currency }),
  get: (tid: string) => api.get<TransactionDetail>(`/transactions/${id(tid)}`),
  audit: (tid: string) => api.get<AuditEntry[]>(`/transactions/${id(tid)}/audit`),
  create: (b: TransactionInput, idempotencyKey: string) => api.post<WriteResult>('/transactions', b, { idempotencyKey }),
  duplicateCheck: (b: TransactionInput) => api.post<Duplicate[]>('/transactions/duplicate-check', b),
  update: (tid: string, b: Record<string, unknown> & { version: number }) => api.patch<Transaction>(`/transactions/${id(tid)}`, b),
  remove: (tid: string, version: number, withRefunds = false) =>
    api.del<Transaction>(`/transactions/${id(tid)}`, { version, confirm: true, with_refunds: withRefunds || undefined }),
  createTransfer: (b: TransferInput, idempotencyKey: string) => api.post<WriteResult>('/transfers', b, { idempotencyKey }),
  updateTransfer: (tid: string, b: Record<string, unknown> & { version: number }) => api.patch<Transaction>(`/transfers/${id(tid)}`, b),
  createRefund: (b: RefundInput, idempotencyKey: string) => api.post<WriteResult>('/refunds', b, { idempotencyKey }),
};

export const recurring = {
  list: () => api.get<Recurring[]>('/recurring'),
  get: (rid: string) => api.get<Recurring>(`/recurring/${id(rid)}`),
  create: (b: Record<string, unknown>, idempotencyKey: string) => api.post<Recurring>('/recurring', b, { idempotencyKey }),
  update: (rid: string, b: Record<string, unknown> & { version: number }) => api.patch<Recurring>(`/recurring/${id(rid)}`, b),
  activate: (rid: string) => api.post<Recurring>(`/recurring/${id(rid)}/activate`),
  deactivate: (rid: string) => api.post<Recurring>(`/recurring/${id(rid)}/deactivate`),
  record: (rid: string) => api.post<{ transaction: Transaction; recurring: Recurring }>(`/recurring/${id(rid)}/record`),
  skip: (rid: string) => api.post<Recurring>(`/recurring/${id(rid)}/skip`),
};

export const ai = {
  /** One message. `key` must be reused when retrying the same message, so it is never handled twice. */
  chat: (message: string, conversationId: string | null, key: string) =>
    request<AiChatResult>('POST', '/ai/chat', {
      body: conversationId ? { message, conversation_id: conversationId } : { message },
      idempotencyKey: key, timeoutMs: AI_REQUEST_TIMEOUT_MS,
    }),
  /** The user's explicit tap: this, not the assistant, deletes the transaction. */
  confirm: (actionId: string) => api.post<AiActionResult>(`/ai/actions/${encodeURIComponent(actionId)}/confirm`),
  cancel: (actionId: string) => api.post<AiActionResult>(`/ai/actions/${encodeURIComponent(actionId)}/cancel`),
  /** Reads a receipt photo or PDF invoice. Nothing is saved: the user reviews the result first. */
  extract: (b: ExtractInput) => request<Extraction>('POST', '/ai/extract', { body: b, timeoutMs: AI_REQUEST_TIMEOUT_MS }),
  /** Turns a recorded voice note (16 kHz mono WAV, base64) into text. Nothing is saved. */
  transcribe: (data_base64: string) =>
    request<{ text: string; duration_seconds: number }>('POST', '/ai/transcribe', { body: { mime_type: 'audio/wav', data_base64 }, timeoutMs: AI_REQUEST_TIMEOUT_MS }),
};

export const budgets = {
  overview: (month?: string, currency?: string) => api.get<BudgetOverview>('/budgets', { month, currency }),
  create: (b: { amount: string; category_id?: string | null; currency?: string }) => api.post<BudgetStatus>('/budgets', b),
  update: (bid: string, amount: string, version: number) => api.patch<BudgetStatus>(`/budgets/${id(bid)}`, { amount, version }),
  remove: (bid: string, version: number) => api.del<void>(`/budgets/${id(bid)}`, { version }),
};
