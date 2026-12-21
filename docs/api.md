# API reference (`/api/v1`)

Full machine-readable schemas: `GET /api/v1/openapi.json`, interactive docs at `/api/v1/docs` (disabled
when `APP_ENV=production`).

## Conventions
* JSON only. Request bodies reject unknown fields (`422`), so protected fields (`user_id`, `version` on
  creates, `is_deleted`, `email_verified`, `refunded_minor`, `source: ai_agent` …) can't be written.
* Auth: `Authorization: Bearer <access_token>`. Identity always comes from the session, never from the body.
* Money in: decimal strings (`"250.50"`). Money out: `amount_minor` (int) + `amount` (string) + `currency`.
* Datetimes: ISO-8601 **with offset**; stored/returned in UTC. Date filters (`date_from`, `date_to`) are
  local calendar dates in the user's timezone, inclusive.
* Creates of ledger entries and recurring rules require `Idempotency-Key` (8–100 chars `[A-Za-z0-9_-:.]`).
* Updates require the `version` you last read. Deletes require `version` and `confirm=true`.
* Errors: `{"error": {"code", "message", "details", "request_id"}}`. Common codes: `validation_failed` 422,
  `unauthenticated`/`session_expired`/`invalid_credentials` 401, `forbidden`/`email_not_verified`/
  `reauthentication_required`/`system_category` 403, `not_found` 404 (also for other users' resources),
  `version_conflict`/`idempotency_key_reused`/domain conflicts 409, `payload_too_large` 413,
  `rate_limited` 429 (+`Retry-After`), `internal_error` 500, `service_unavailable` 503.
* Body limit 1 MB (8 MB for `POST /ai/extract` only). Responses carry `X-Request-ID`, `Cache-Control: no-store` and security headers.

## Auth
| Method | Path | Auth | Body → Response |
|---|---|---|---|
| POST | /auth/register | – | {email, password, display_name, currency?, timezone?} → 202 generic message |
| POST | /auth/verify-email | – | {token} → 200 |
| POST | /auth/resend-verification | – | {email} → 202 generic |
| POST | /auth/login | – | {email, password, device_name?, platform?} → tokens |
| POST | /auth/refresh | – | {refresh_token} → new tokens (rotation) |
| POST | /auth/logout | ✔ | → 204 (current session revoked) |
| POST | /auth/forgot-password | – | {email} → 202 generic |
| POST | /auth/reset-password | – | {token, new_password} → 200 (all sessions revoked) |
| POST | /auth/change-password | ✔ | {current_password, new_password} → 200 (other sessions revoked) |
| POST | /auth/reauthenticate | ✔ | {password} → {reauthenticated_at, valid_for_seconds} |
| GET | /auth/sessions | ✔ | → [{id, device_name, platform, ip_prefix, created_at, last_seen_at, current}] |
| DELETE | /auth/sessions/{id} | ✔ | → 204 (own sessions only) |
| DELETE | /auth/sessions | ✔ | → revoke all except current |

## Users & privacy
| Method | Path | Notes |
|---|---|---|
| GET/PATCH | /users/me | profile {display_name, full_name, onboarding_completed} |
| GET/PATCH | /users/me/preferences | currency, ui_language (en/hi), input_languages (en/hi/hinglish), timezone, date_format, number_format (indian/international), week_start, theme, notifications{…}, privacy{…}; nested groups merge |
| GET | /users/me/export | streamed JSON of all user data; requires re-auth within 10 min; 5/hour |
| POST | /users/me/deletion-request | {password} → {confirmation_token (10 min), confirm_phrase, scope[], retention_notice} |
| POST | /users/me/deletion-request/confirm | {confirmation_token, confirm_phrase:"DELETE MY ACCOUNT"} → deletion receipt |

## Accounts (tracking labels; no bank connectivity)
| Method | Path | Notes |
|---|---|---|
| POST | /accounts | {name, type, custom_type_label?, currency?, institution_name?, last4?, color?, icon?, notes?, sort_order?, is_default?} |
| GET | /accounts?include_inactive= | |
| GET/PATCH | /accounts/{id} | PATCH accepts optional `version`; currency locked once used |
| POST | /accounts/{id}/deactivate · /reactivate | deactivating clears default |

## Ledger
| Method | Path | Notes |
|---|---|---|
| POST | /transactions | {type, amount, currency?, occurred_at?, title?, category_id?, merchant?, description?, payment_method_id?, account_id?, counter_account_id?, refund_of_id?, notes?, tags?, attachment_ref?, status?, source?} + Idempotency-Key → {transaction, idempotent_replay, possible_duplicates} 201/200 |
| POST | /transactions/duplicate-check | same body, nothing written → [{transaction, reasons, strength}] |
| GET | /transactions | filters: q, type*, category_id*, account_id*, payment_method_id*, currency, status*, merchant, tag, date_from, date_to, min_amount, max_amount; sort date_desc/date_asc/amount_desc/amount_asc; limit ≤ 100; cursor → {items, next_cursor} (* repeatable) |
| GET | /transactions/summary | date_from, date_to, currency → totals |
| GET | /transactions/{id} | {transaction, original_expense, linked_refunds, possible_duplicates} |
| PATCH | /transactions/{id} | {version, …fields}; null clears optional fields |
| DELETE | /transactions/{id}?version&confirm=true[&with_refunds=true] | soft delete |
| GET | /transactions/{id}/audit | ordered audit rows |
| GET | /transactions/{id}/refunds | live linked refunds |
| POST | /transfers | {amount, from_account_id, to_account_id, currency?, occurred_at?, title?, notes?, payment_method_id?, tags?} + key |
| GET/PATCH/DELETE | /transfers/{id} | PATCH accepts from_account_id/to_account_id |
| POST | /refunds | {amount, refund_of_id?, currency?, occurred_at?, …} + key |
| GET/PATCH/DELETE | /refunds/{id} | PATCH refund_of_id to relink, null to unlink |
| GET/POST | /categories | GET ?kind=&include_archived= ; POST {kind, name, icon?, color?, sort_order?} |
| GET/PATCH | /categories/{id} | system categories → 403 on change |
| POST | /categories/{id}/archive · /restore | |
| GET/POST | /payment-methods | {name, kind, account_id?} |
| PATCH | /payment-methods/{id} | |
| POST | /payment-methods/{id}/deactivate · /reactivate | |
| GET/POST | /recurring | POST {type, amount, title, frequency, interval?, start_date, end_date?, category_id?, merchant?, account_id?, payment_method_id?, notes?, tags?, currency?} + key |
| GET/PATCH | /recurring/{id} | PATCH requires version; schedule edits recompute next occurrence |
| POST | /recurring/{id}/activate · /deactivate · /record · /skip | record = post the due occurrence to the ledger |

## Budgets
Monthly spending limits in one currency: one **overall** budget (`category_id: null`) and/or one per
**expense** category, per currency. A budget applies to every month; its status is computed for the month
you ask for. `spent` uses the ledger's own rules (same numbers as `GET /transactions/summary`): completed,
non-deleted expenses minus refunds in that currency and month (user's timezone). A refund counts against
the category of the expense it refunds. Transfers, income, pending and other-currency entries are ignored.

| Method & path | Purpose |
|---|---|
| `GET /budgets?month=YYYY-MM&currency=XXX` | Both optional (default: this month in your timezone, your preferred currency). → `{month, currency, date_from, date_to, overall: BudgetStatus \| null, categories: [BudgetStatus] (most used first), total_spent_minor}` |
| `POST /budgets` | `{amount: "5000.00", category_id?: str \| null, currency?}` → 201 BudgetStatus for the current month. 409 `budget_exists` if that (category, currency) already has one; 404 unknown/other user's category; 422 `category_kind_mismatch` (income category) / `category_archived`. |
| `PATCH /budgets/{id}` | `{amount, version}` → BudgetStatus. 409 `version_conflict` on a stale version. |
| `DELETE /budgets/{id}?version=N` | 204. 409 on a stale version; 404 for unknown / other users' budgets. |

`BudgetStatus = {id, category: {id, name, color, icon} | null, amount_minor, amount, currency, spent_minor,
remaining_minor (negative when over), percent_used ("85.0", one decimal), status: "ok" | "warning" (≥ 80 %) |
"over" (spent > amount), version, created_at, updated_at}`. Create/update/delete are recorded as security
audit events (`budget.created` / `budget.updated` / `budget.deleted`); budgets are in the data export and
removed with the account.

## AI assistant
| Method & path | Purpose |
|---|---|
| `POST /ai/chat` (Idempotency-Key) | One chat turn: `{message, conversation_id?}` → `{conversation_id, reply, actions[], degraded, idempotent_replay}`. 503 `ai_unavailable` when the model can't be used; nothing is changed in that case. |
| `POST /ai/actions/{id}/confirm` | Carries out a deletion the assistant proposed (the user's tap). 409 if it expired, was cancelled or the entry changed. |
| `POST /ai/actions/{id}/cancel` | Discards the proposal. |
| `POST /ai/extract` | Reads a receipt or invoice. Body (JSON): `{kind: "image" \| "pdf", mime_type: "image/jpeg" \| "image/png" \| "image/webp" \| "application/pdf", data_base64, filename?}`. → `{document_type: "receipt" \| "invoice" \| "other", merchant, title, date: "YYYY-MM-DD" \| null, currency, total: decimal string \| null, items: [{description, amount}], suggested_category: {id, name} \| null, payment_method_hint, confidence: "high" \| "medium" \| "low", warnings: [str]}`. **Nothing is saved**: the app pre-fills an expense form the user confirms. Images go to the vision model (`AI_VISION_MODEL`); PDFs' text layer (pypdf) goes to `AI_MODEL`. Amounts are checked against the currency, dates must be real and not in the future, the category must be one of the user's active expense categories. 413 `payload_too_large` (> 6 MB decoded), 422 `validation_failed` (bad base64 / type mismatch), 422 `unreadable_document` (unusable result, or a scanned PDF without text — send a photo), 429 (10/min per user), 503 `ai_unavailable`. Document contents are never logged. |
| `POST /ai/transcribe` | Turns a voice note into text. Body: `{mime_type: "audio/wav", data_base64}`: 16 kHz mono 16-bit PCM WAV (the web app converts whatever the browser recorded), at most 2 minutes / 5 MB. → `{text, duration_seconds}`. **Nothing is saved**: the app then sends `text` to `/ai/chat`. Audio goes to `AI_AUDIO_MODEL` (an audio-capable NVIDIA model); neither the audio nor the words are logged or stored. 422 `validation_failed` (not a PCM WAV / bad base64), 422 `unreadable_audio` (too short, or nothing intelligible said), 413 (over 2 minutes), 429 (20/min per user), 503 `ai_unavailable`. |

Details: [ai-assistant.md](ai-assistant.md).

## Meta
`GET /health` → `{status: ok}` after a database ping.
