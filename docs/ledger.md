# Financial ledger (Module 2)

The `transactions` collection is the single source of truth for financial facts. Only
`app/ledger/transactions.py` writes it (recurring posting and future modules call that service).
Nothing — AI output, memory, caches, client state — can create or alter ledger facts except through it.

## Transaction types
| Type | Meaning | Account fields | Category | Counted as |
|---|---|---|---|---|
| expense | money spent | `account_id` (optional) = paid from | expense kind (optional) | expense |
| income | money received | `account_id` (optional) = received into | income kind (optional) | income |
| refund | money returned for a purchase | `account_id` optional; `refund_of_id` optional → original expense | expense kind (defaults to the original's) | reduces spending; **never income** |
| transfer | move between the user's own accounts | `account_id` = from, `counter_account_id` = to (both required, different, owned, active, same currency) | none | **neither** |

`status`: `completed` (counts) or `pending` (recorded but not counted — e.g. an unpaid bill/invoice).
`source`: clients may send `manual` or `offline_draft`; `recurring`, `import`, `ai_agent`, `invoice`
are reserved for server-side code.

Required on create: `type`, `amount`. Currency defaults to the user's preference, `occurred_at` to now;
everything else is optional — unknown values are left empty, never invented. Display falls back to
merchant → category → type for the title (`display_title`).

## Amount precision
* API input is a decimal **string** in major units (`"250.50"`); JSON numbers are rejected.
* Converted exactly to integer minor units using the currency exponent (INR 2, JPY 0, KWD 3 …).
* More fractional digits than allowed → rejected (trailing zeros are fine: `"10.500"` INR = 1050).
  No rounding ever happens.
* Range 1 … 999 999 999 999 999 minor units (≤ 2^53, safe for JavaScript clients); enforced again
  by the database validator.
* Totals are database `$sum`s of integers, per currency; currencies are never mixed or converted.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> Live: create (Idempotency-Key) v1
  Live --> Live: update (version n → n+1, audit row)
  Live --> Deleted: delete (confirm=true, version) → soft delete, audit row
  Deleted --> [*]: account deletion only
```
* **Edit** — any field; `version` must match (`409 version_conflict` otherwise). Rules: only
  expense↔income type switches (and not when refunds are linked; a matching category must be supplied);
  an expense's amount can't go below its refunded total and its currency can't change while refunds
  exist; archived categories / inactive accounts already on the entry stay valid, but newly chosen ones
  must be active.
* **Delete** — requires `confirm=true` and the current `version`. Soft delete (`is_deleted`): the entry
  disappears from lists, details and totals but remains for audit, links and idempotent replays. An
  expense with live refunds returns `409 has_linked_refunds` (with the refund ids) unless
  `with_refunds=true`, which deletes them in the same transaction. Deleting a refund releases its amount
  from the original's refunded total.

## Transfers
One document = one logical transfer. Because it is one row, it is atomic, can't be half-recorded,
and can't be counted twice; account filters match either side. Totals exclude `type: transfer`
(the summary reports only `transfer_count`). Cross-currency transfers are rejected (needs an
exchange-rate decision). Tracking accounts are labels — no balances are computed or claimed.

## Refunds
* Linked refunds update the original's `refunded_minor` with a conditional increment
  (`refunded + delta ≤ amount`) inside the same transaction, plus an audit row on the original
  (`refund_linked` / `refund_changed` / `refund_unlinked`). Two concurrent refunds that together exceed
  the original cannot both commit. The collection validator enforces the same bound.
* Partial refunds: any number of refunds up to the original amount. Same currency as the original.
* Unlinked refunds (original unknown) are allowed and treated identically in totals.
* Relinking / unlinking is an update of `refund_of_id`; counters on both expenses are adjusted atomically.

### Deterministic totals (`GET /transactions/summary`)
```
expense_total = Σ completed live expenses          (in currency C, in period)
refund_total  = Σ completed live refunds           (linked + unlinked)
net_spending  = expense_total − refund_total
income_total  = Σ completed live income
net_cash_flow = income_total − net_spending        (cash flow, NOT a bank balance)
```
Refunds are attributed to the period of the refund's own date.

## Recurring transactions
A rule is configuration and never counts in totals. A ledger entry exists only after posting succeeds.

```mermaid
flowchart LR
  R[Rule active, next_occurrence_date = D] -->|D ≤ today in user tz| P{post}
  P -->|user taps Record now<br/>POST /recurring/id/record| C[ledger.create<br/>key recurring:id:D<br/>unique recurring_id+D]
  P -->|operator/scheduler<br/>python -m app.cli post-due-recurring| C
  C --> A[advance next date<br/>conditional on next == D]
  R -->|skip| A
  A -->|beyond end_date| E[inactive]
```
* Frequencies daily/weekly/monthly/yearly × interval. Monthly/yearly keep the start date's day and clamp
  to month end (31 Jan → 28/29 Feb → 31 Mar).
* Posted entries are dated 12:00 local time on the occurrence date, `source: recurring`.
* Double protection against duplicate occurrences (idempotency key + unique index); re-running the
  CLI is safe and catches up missed occurrences.
* **No scheduler is deployed.** Nothing posts automatically until an operator schedules the CLI command
  (e.g. cron / a cloud scheduler hourly). Open decision: whether auto-posting should be opt-in per rule.

## Duplicate detection
Two separate protections:
1. **Idempotency** (exact retries): `Idempotency-Key` header is mandatory on creates. Stored on the entry
   with a unique `(user_id, idempotency_key)` index and a SHA-256 fingerprint of the request. Same key +
   same body → original record, `200` + `Idempotent-Replayed: true`. Same key + different body → `409
   idempotency_key_reused`. Concurrent duplicates resolve to one row. Keys never expire, so an offline
   draft retried days later is still safe.
2. **Possible duplicates** (two genuinely separate submissions of the same purchase) — advisory only:
   candidates have the same type, currency and exact amount within ±24 h, with compatible merchant (same,
   or one side blank) and compatible account (same, or one side blank). Reasons are listed
   ("Same merchant (Uber)", "4 min apart" …); strength `high` = within 10 minutes and a matching
   merchant/account/payment method. Shown at entry time (`POST /transactions/duplicate-check`, and in
   every create response) and on the detail screen. Nothing is blocked or deleted automatically.

## Audit history
Every create/update/delete (and refund-counter change on an original) writes one `transaction_audit`
row in the same DB transaction: `seq` (= version after the change; unique per transaction), event type,
changed fields with old/new values, actor `{type: user|recurring|system|ai_agent, id}`, request id.
Exposed read-only at `GET /transactions/{id}/audit` (owner only, works for deleted entries). There is no
endpoint to modify or delete audit rows; they are removed only by account deletion.

## Accounting rules → enforcement → tests (`tests/accounting/`)
| # | Rule | Enforced by |
|---|---|---|
| 1 | Net cash flow = income − expenses, not a balance | summary formula; no balance anywhere |
| 2 | Transfers are neither income nor expense | type `transfer`, excluded from sums |
| 3 | Refunds linked to originals when possible | `refund_of_id` + counter + audit |
| 4 | Refunds never become income | separate type; summary treats them as negative spending |
| 5 | Unpaid invoice ≠ paid expense | `status: pending` excluded from totals |
| 6 | Invoice and its payment not counted twice | unique (user_id, invoice_ref) for completed live entries |
| 7 | Integer minor units | money module + schema + DB validator |
| 8 | Deleted entries excluded | `is_deleted` in every active query |
| 9 | Failed writes never report success | transactions; response only after commit; DB errors → 5xx "Nothing was saved" |
| 10 | Ledger is the source of truth, scoped to its owner | single write path; `user_id` from session in every filter |

## Payment methods vs accounts
* **Account** (Module 1) = *where* money sits/moves (Savings, Wallet, Credit card …).
* **Payment method** (Module 2) = *how* it moved (UPI, debit card, cash …), user-defined, optionally
  linked to an account. A transaction may have both, either or neither.

## Categories
18 system defaults (12 expense, 6 income) are shared, read-only documents (`user_id: null`). Users add
custom categories (unique per kind, can't shadow a default name), rename, recolour/re-icon, order
(`sort_order`), archive and restore. Archived categories disappear from pickers; existing entries keep and
display them. Categories are never hard-deleted while referenced. Kind must match the transaction type.

## Future AI integration contract
* AI tools must call ledger *services* (or the HTTP API) with an actor of `{type: "ai_agent", id: …}`
  and an idempotency key; they get the same validation, ownership checks and audit trail as users.
* No component may write `transactions` / `transaction_audit` directly.
* Proposed entries that the user hasn't confirmed should be created as `status: pending` (or kept outside
  the ledger) so they never affect totals until confirmed.
* `attachment_ref` and `invoice_ref` are reserved hooks for the attachments and invoice modules.
