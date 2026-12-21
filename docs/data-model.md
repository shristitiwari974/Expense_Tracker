# Data model (MongoDB)

All ids are UUID strings. Timestamps are UTC (`tz_aware` codec). Every user-owned document carries
`user_id`; every query filters by the session's user id. Schema changes go through versioned
migrations in `backend/app/migrations/versions/` (`python -m app.cli migrate`), which create
collections, `$jsonSchema` validators (validationLevel strict) and indexes.

## Entity relationships

```mermaid
erDiagram
  USERS ||--o{ SESSIONS : has
  USERS ||--o{ ONE_TIME_TOKENS : has
  USERS ||--o{ AUDIT_EVENTS : "security log"
  USERS ||--o{ FINANCIAL_ACCOUNTS : owns
  USERS ||--o{ CATEGORIES : "custom (system ones have user_id null)"
  USERS ||--o{ PAYMENT_METHODS : owns
  USERS ||--o{ TRANSACTIONS : owns
  USERS ||--o{ RECURRING_RULES : owns
  TRANSACTIONS ||--o{ TRANSACTION_AUDIT : history
  TRANSACTIONS }o--o| FINANCIAL_ACCOUNTS : "account_id / counter_account_id"
  TRANSACTIONS }o--o| CATEGORIES : category_id
  TRANSACTIONS }o--o| PAYMENT_METHODS : payment_method_id
  TRANSACTIONS |o--o{ TRANSACTIONS : "refund_of_id (refund → expense)"
  RECURRING_RULES ||--o{ TRANSACTIONS : "recurring_id + occurrence_date"
  PAYMENT_METHODS }o--o| FINANCIAL_ACCOUNTS : "optional link"
```

MongoDB has no foreign keys. Referential integrity is enforced by (a) the service layer validating
every reference *with the owner's id in the filter* inside the same transaction as the write, (b)
never hard-deleting referenced documents during normal use (accounts/categories/payment methods are
deactivated/archived; ledger entries are soft-deleted), and (c) the deletion lifecycle removing a
user's documents children-first. Profile and preferences are embedded in `users` (always read together).

## Module 1 collections
| Collection | Key fields | Constraints / indexes |
|---|---|---|
| `users` | email, email_normalized, password_hash, email_verified_at, status (active/disabled/pending_deletion), profile{display_name, full_name, onboarding_completed_at}, preferences{currency, ui_language, input_languages, timezone, date_format, number_format, week_start, theme, notifications{}, privacy{}}, version | `uq_email` unique on email_normalized; validator on required fields & status enum |
| `sessions` | user_id, access_hash, refresh_hash, prev_refresh_hash, *_expires_at, absolute_expires_at, revoked_at, revoke_reason, device_name, platform, ip_prefix, reauthenticated_at, purge_at | unique access_hash, unique refresh_hash, prev_refresh_hash, (user_id, revoked_at, created_at), TTL purge_at |
| `one_time_tokens` | user_id, purpose (verify_email/reset_password/confirm_deletion), token_hash, expires_at, used_at | unique token_hash, (user_id, purpose), TTL purge_at |
| `rate_limits` | `_id` = scope:hash:window, count, expires_at | TTL expires_at |
| `audit_events` | user_id (null for tombstones), event_type, metadata (redacted), ip, request_id | (user_id, created_at) |
| `financial_accounts` | name, name_key, type (8 types), custom_type_label, currency, institution_name, last4, color, icon, notes, sort_order, is_active, is_default, version | unique (user_id, name_key); **unique partial (user_id) where is_default** (one default per user); currency/last4 patterns |

## Module 2 collections
| Collection | Key fields | Constraints / indexes |
|---|---|---|
| `categories` | user_id (null = system default), kind (expense/income), name, name_key, icon, color, sort_order, is_system, is_archived | unique (user_id, kind, name_key); (user_id, kind, is_archived, sort_order). 18 defaults seeded with stable ids `sys-exp-*` / `sys-inc-*` |
| `payment_methods` | name, name_key, kind (cash, upi, debit_card, credit_card, net_banking, wallet, cheque, bank_transfer, other), account_id?, is_active | unique (user_id, name_key) |
| `transactions` | type, amount_minor, currency, title, category_id, merchant, merchant_key, description, occurred_at, payment_method_id, account_id, counter_account_id, refund_of_id, refunded_minor, notes, tags[], attachment_ref, status (completed/pending), source (manual/offline_draft/recurring/import/ai_agent/invoice), invoice_ref, recurring_id, occurrence_date, is_deleted, deleted_at, idempotency_key, idempotency_fingerprint, search_text, created_by, version | see below |
| `transaction_audit` | user_id, transaction_id, seq, event_type, changed_fields, changes{field:{old,new}}, related_transaction_id, actor{type,id}, request_id | **unique (transaction_id, seq)**, (user_id, created_at) |
| `recurring_rules` | template (type, amount_minor, currency, title, category_id, merchant, account_id, payment_method_id, notes, tags), frequency, interval, start_date, end_date, next_occurrence_date, last_posted_date, is_active, idempotency_key, version | (user_id, is_active, next_occurrence_date), (is_active, next_occurrence_date), unique partial (user_id, idempotency_key) |

### `transactions` validator (database-enforced invariants)
* `amount_minor` int/long, 1 … 999 999 999 999 999 (floats, zero, negatives rejected).
* `refunded_minor` 0 … amount_minor (`$expr`), and non-zero only for expenses.
* transfer ⇒ both accounts set, different, no category, no refund link; non-transfer ⇒ no counter account.
* only refunds have `refund_of_id`; enums for type/status/source; tags ≤ 20 × 30 chars.

### `transactions` indexes and the queries they serve
| Index | Serves |
|---|---|
| (user_id, is_deleted, occurred_at -1, _id -1) | Activity list, date ranges, keyset pagination, summary `$match`, text search scan bound |
| (user_id, is_deleted, amount_minor -1, _id -1) | amount sorting |
| (user_id, category_id, occurred_at -1) partial live | category filter |
| (user_id, account_id, occurred_at -1) / (user_id, counter_account_id, occurred_at -1) | account filter (either side of a transfer), account-in-use check |
| (user_id, merchant_key, occurred_at -1) | merchant filter |
| (user_id, payment_method_id, occurred_at -1) | payment method filter |
| (user_id, type, amount_minor, occurred_at) partial live | duplicate detection probe |
| (refund_of_id) partial | linked refunds |
| **unique** (user_id, idempotency_key) partial | idempotent creates |
| **unique** (recurring_id, occurrence_date) partial | one ledger entry per recurring occurrence |
| **unique** (user_id, invoice_ref) partial completed & live | an invoice can be settled once (accounting rule 5) |

Free-text search is an escaped, case-insensitive substring match on `search_text`, evaluated only within
the user's index range. At very large per-user volumes the upgrade path is an Atlas Search index.

## AI assistant collections (migration v0003)
| Collection | Key fields | Constraints / indexes |
|---|---|---|
| `ai_conversations` | user_id, messages[] (role, text, note, at; last 40 kept), created_at, updated_at | (user_id, updated_at). The owner is checked on every read. |
| `ai_turns` | `_id` = `user_id:Idempotency-Key`, request_hash, response, created_at | TTL 2 days. A replayed chat request returns the stored answer, and a different body under the same key gets 409. |
| `ai_pending_actions` | user_id, kind (`delete_transaction`), transaction_id, expected_version, status (pending/executing/done/cancelled/failed), expires_at | TTL 1 day after `expires_at`. The pending → executing claim is atomic, so a double tap can't delete twice. |

AI-made entries are ordinary `transactions` with `source: "ai_agent"`. Their audit records have the actor `{type: "ai_agent"}`.

## Budgets (migration v0004)
| Collection | Key fields | Constraints / indexes |
|---|---|---|
| `budgets` | user_id, category_id (expense category, or `null` = overall monthly budget), currency, amount_minor (int > 0), created_at, updated_at, version | Unique (user_id, category_id, currency). Validator enforces types, ISO currency, amount range and version ≥ 1. Updates and deletes filter on `version`. |

Budgets store only the limit. Spending is never stored: it is computed on read from `transactions` by
`ledger.summary.totals` (overall) and `ledger.summary.category_breakdown` (per category), the same code
the summary endpoint and the assistant use. Exported in the `budgets` section; removed by account deletion.

## Transactions & concurrency
Multi-document writes use `run_in_transaction` (snapshot read concern, majority write concern, driver
retries for transient errors). Optimistic concurrency uses `version` in update filters; concurrent
writers to the same document conflict and the loser re-reads and fails with `409 version_conflict`.

## Retention
| Data | Retention |
|---|---|
| Sessions | purged 30 days after absolute expiry (TTL) |
| One-time tokens | purged 7 days after expiry (TTL) |
| Rate-limit windows | seconds after the window ends (TTL) |
| Soft-deleted transactions + audit | kept until account deletion (needed for history/integrity) |
| Everything for a user | removed by account deletion (see security-privacy.md) |
