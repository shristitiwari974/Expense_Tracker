// Mirrors backend response/request schemas (backend/app/**/router.py, backend/app/ledger/schemas.py).

export type TxnType = 'expense' | 'income' | 'refund' | 'transfer';
export type AccountType = 'cash' | 'savings_bank' | 'current_account' | 'credit_card' | 'debit_card' |
  'digital_wallet' | 'upi' | 'custom';
export type PaymentKind = 'cash' | 'upi' | 'debit_card' | 'credit_card' | 'net_banking' | 'wallet' | 'cheque' |
  'bank_transfer' | 'other';

export interface Profile {
  id: string; email: string; email_verified: boolean; status: string; display_name: string;
  full_name: string | null; onboarding_completed: boolean; created_at: string;
}

export interface Preferences {
  currency: string; ui_language: 'en' | 'hi'; input_languages: ('en' | 'hi' | 'hinglish')[]; timezone: string;
  date_format: string; number_format: 'indian' | 'international'; week_start: string; theme: 'system' | 'light' | 'dark';
  notifications: Record<string, boolean>; privacy: Record<string, boolean>;
}

export interface Account {
  id: string; name: string; type: AccountType; custom_type_label: string | null; currency: string;
  institution_name: string | null; last4: string | null; color: string | null; icon: string | null;
  notes: string | null; sort_order: number; is_active: boolean; is_default: boolean; version: number;
}

export interface Category {
  id: string; kind: 'expense' | 'income'; name: string; icon: string | null; color: string | null;
  sort_order: number; is_system: boolean; is_archived: boolean; version: number;
}

export interface PaymentMethod { id: string; name: string; kind: PaymentKind; account_id: string | null; is_active: boolean; version: number }

export interface Ref { id: string; name: string; kind?: string | null; icon?: string | null; color?: string | null; is_archived?: boolean | null; is_active?: boolean | null }

export interface Transaction {
  id: string; type: TxnType; amount_minor: number; amount: string; currency: string; title: string | null;
  display_title: string; category: Ref | null; merchant: string | null; description: string | null;
  occurred_at: string; occurred_on_local: string; payment_method: Ref | null; account: Ref | null;
  counter_account: Ref | null; refund_of_id: string | null; refunded_minor: number; refundable_minor: number;
  notes: string | null; tags: string[]; attachment_ref: string | null; source: string; status: 'completed' | 'pending';
  recurring_id: string | null; is_deleted: boolean; created_at: string; updated_at: string; version: number;
}

export interface Duplicate { transaction: Transaction; reasons: string[]; strength: 'high' | 'medium' }
export interface WriteResult { transaction: Transaction; idempotent_replay: boolean; possible_duplicates: Duplicate[] }
export interface TransactionDetail {
  transaction: Transaction; original_expense: Transaction | null; linked_refunds: Transaction[]; possible_duplicates: Duplicate[];
}
export interface Page<T> { items: T[]; next_cursor: string | null }
export interface AuditEntry {
  seq: number; event_type: string; changed_fields: string[]; changes: Record<string, { old: unknown; new: unknown }>;
  actor_type: string; related_transaction_id: string | null; created_at: string;
}
export interface Summary {
  currency: string; expense_total_minor: number; refund_total_minor: number; net_spending_minor: number;
  income_total_minor: number; net_cash_flow_minor: number; transfer_count: number; transaction_count: number; note: string;
}

export interface Recurring {
  id: string; type: 'expense' | 'income'; amount_minor: number; amount: string; currency: string; title: string | null;
  category: Ref | null; merchant: string | null; account: Ref | null; payment_method: Ref | null; notes: string | null;
  tags: string[]; frequency: 'daily' | 'weekly' | 'monthly' | 'yearly'; interval: number; start_date: string;
  end_date: string | null; next_occurrence_date: string | null; is_due: boolean; last_posted_date: string | null;
  is_active: boolean; version: number;
}

export interface Session { id: string; device_name: string | null; platform: string | null; ip_prefix: string | null; created_at: string; last_seen_at: string | null; current: boolean }

/** Body for creating an expense/income/refund via POST /transactions. Amount is a decimal string. */
export interface TransactionInput {
  type: TxnType; amount: string; currency?: string; occurred_at?: string; title?: string; category_id?: string;
  merchant?: string; description?: string; payment_method_id?: string; account_id?: string;
  counter_account_id?: string; refund_of_id?: string; notes?: string; tags?: string[]; status?: 'completed' | 'pending';
  source?: 'manual' | 'offline_draft';
}
export interface TransferInput {
  amount: string; currency?: string; from_account_id: string; to_account_id: string; occurred_at?: string;
  title?: string; notes?: string; source?: 'manual' | 'offline_draft';
}
export interface RefundInput {
  amount: string; currency?: string; refund_of_id?: string; occurred_at?: string; title?: string; merchant?: string;
  notes?: string; account_id?: string; source?: 'manual' | 'offline_draft';
}

// ---------------------------------------------------------------- AI assistant (POST /ai/chat)

export interface AiSummaryAction {
  type: 'spending_summary'; label: string; date_from: string; date_to: string; currency: string;
  net_spending_minor: number; expense_total_minor: number; refund_total_minor: number; income_total_minor: number;
  net_cash_flow_minor: number; transaction_count: number;
  by_category: { name: string; net_spending_minor: number }[];
  category: { name: string; net_spending_minor: number } | null;
  comparison: { date_from: string; date_to: string; net_spending_minor: number; change_minor: number; change_percent: string | null } | null;
  biggest_expenses: Transaction[];
}

/** Cards built by the server from what the ledger actually stored (not from the model's words). */
export type AiAction =
  | { type: 'transaction_created'; transaction: Transaction; idempotent_replay: boolean; possible_duplicates: Transaction[] }
  | { type: 'transaction_updated'; transaction: Transaction; previous: Transaction; changed_fields: string[] }
  | { type: 'transactions_found'; items: Transaction[]; has_more: boolean }
  | { type: 'choose_transaction'; purpose: 'update' | 'delete'; items: Transaction[] }
  | { type: 'confirm_delete'; action_id: string; transaction: Transaction; expires_in_seconds: number }
  | AiSummaryAction;

export interface AiChatResult {
  conversation_id: string; reply: string; actions: AiAction[]; degraded: boolean; idempotent_replay: boolean;
}
export interface AiActionResult { status: string; transaction_id: string | null; already_done: boolean }

// ---------------------------------------------------------------- Budgets (GET/POST/PATCH/DELETE /budgets)

export interface BudgetStatus {
  id: string; category: { id: string; name: string; color: string | null; icon: string | null } | null;
  amount_minor: number; amount: string; currency: string; spent_minor: number; remaining_minor: number;
  percent_used: string; status: 'ok' | 'warning' | 'over'; version: number; created_at: string; updated_at: string;
}
export interface BudgetOverview {
  month: string; currency: string; date_from: string; date_to: string; overall: BudgetStatus | null;
  categories: BudgetStatus[]; total_spent_minor: number;
}

// ---------------------------------------------------------------- Receipt / invoice reading (POST /ai/extract)

export interface ExtractInput {
  kind: 'image' | 'pdf'; mime_type: string; data_base64: string; filename?: string;
}
export interface Extraction {
  document_type: 'receipt' | 'invoice' | 'other'; merchant: string | null; title: string | null; date: string | null;
  currency: string | null; total: string | null; items: { description: string; amount: string | null }[];
  suggested_category: { id: string; name: string } | null; payment_method_hint: string | null;
  confidence: 'high' | 'medium' | 'low'; warnings: string[];
}
