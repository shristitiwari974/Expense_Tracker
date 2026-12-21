# Architecture

## System overview

```mermaid
flowchart LR
  A[Android app<br/>Expo / React Native] -->|HTTPS JSON<br/>Bearer tokens| API
  I[iOS app<br/>Expo / React Native] -->|same API| API
  subgraph API[FastAPI backend /api/v1]
    MW[Middleware: request id, size limit,<br/>security headers, CORS, error envelope]
    AUTH[auth: sessions, verification, recovery]
    USERS[users: profile, preferences,<br/>export, deletion]
    ACC[accounts: tracking accounts]
    LEDGER[ledger: transactions, transfers, refunds,<br/>categories, payment methods, recurring,<br/>duplicates, audit, summary]
    LIFE[core.lifecycle: export/deletion registry]
  end
  API --> DB[(MongoDB Atlas<br/>replica set)]
  CLI[app.cli: migrate,<br/>post-due-recurring,<br/>resume-deletions] --> DB
```

There is exactly one backend, one database and one set of business rules. The mobile apps present
data, keep temporary offline drafts, validate input for fast feedback, and synchronise; they never
compute authoritative financial facts.

## Request path for a financial write

```mermaid
sequenceDiagram
  participant App
  participant API as FastAPI router
  participant Auth as get_auth (session check)
  participant Svc as ledger service
  participant DB as MongoDB (transaction)
  App->>API: POST /transactions + Idempotency-Key + Bearer
  API->>Auth: hash token → session → active user
  API->>API: schema validation (strict, decimal-string amounts)
  API->>Svc: create(user_id from session, data)
  Svc->>DB: idempotency lookup
  Svc->>DB: BEGIN; ownership checks; business rules;<br/>insert entry (+refund counter update) + audit row; COMMIT
  DB-->>Svc: committed
  Svc-->>API: document
  API-->>App: 201 (or 200 replay) — only after commit
```

## Module boundaries
| Package | Owns | Depends on |
|---|---|---|
| `app.core` | config-free primitives: errors, money, security, logging, rate limits, email, lifecycle registry, security audit | db |
| `app.auth` | users' credentials, sessions, one-time tokens | core |
| `app.users` | profile, preferences, export, deletion orchestration | auth, core |
| `app.accounts` | personal tracking accounts; usage-check extension point | auth, core |
| `app.ledger` | everything financial (Module 2) | accounts (lookup only), auth, core |

Module 1 never imports Module 2. Module 2 plugs into Module 1 through two extension points:
`core.lifecycle.register` (export + deletion) and `accounts.service.register_usage_checker`.
Future modules (memory, attachments, AI) must use the same extension points and call ledger services
rather than writing ledger collections.

## Key decisions
| Decision | Reasoning |
|---|---|
| Opaque bearer tokens (access 15 min + rotating refresh), hashed at rest | Mobile-first: no cookies/CSRF surface; revocation is immediate because every request checks the session row; a DB leak yields no usable tokens. |
| Integer minor units, decimal-string API input | Exact money; JSON floats are rejected at the schema; JS-safe maximum (< 2^53). |
| One document per transfer | One logical operation, impossible to double count; atomic by construction. |
| `refunded_minor` counter on expenses, updated conditionally in the same transaction as the refund | Refund totals can't exceed the original even under concurrency; also enforced by a collection validator. |
| Soft delete for ledger entries | Deleted entries leave every total, but audit history, refund links and idempotency replays remain consistent. |
| Optimistic concurrency (`version`) | No silent overwrites; clients reload on 409. |
| Idempotency key stored on the entry with a unique index | Duplicate submits/retries resolve to the same record permanently (offline drafts may retry days later). |
| `$jsonSchema` + `$expr` collection validators | The database itself rejects floats, non-positive amounts, malformed transfers and over-refunds even if application code has a bug. |
| Rate limits stored in MongoDB | Correct across multiple API instances without adding Redis. |
| Two-phase, registry-driven account deletion | Scales past single-transaction limits; account locked instantly; resumable; future modules can't be skipped. |
| Recurring posting via explicit trigger (user "Record now" or CLI) | No scheduler exists yet; we don't pretend automatic posting runs. |
| Synchronous PyMongo + FastAPI threadpool | Simple, well-supported driver behaviour; one pooled client per process. |
