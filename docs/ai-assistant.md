# AI assistant (Ask AI tab)

One bounded assistant that can **add, find, change and remove** the user's transactions and answer
**spending questions**. It never touches the database itself: it can only ask for one of five
approved tools, and each tool goes through the same ledger services as the app's own screens.

## Architecture

```
 Android / iOS app (Expo)                         Backend (FastAPI)                               MongoDB Atlas
 ┌────────────────────┐  POST /api/v1/ai/chat     ┌───────────────────────────────────────────┐
 │ Ask AI tab         │  Bearer token +           │ ai/router.py   auth → rate limit → replay?│
 │  bubbles, cards,   │  Idempotency-Key ───────▶ │ ai/orchestrator.py  bounded loop (≤6)     │
 │  Delete / Keep     │                           │   │  ▲                                     │
 └────────┬───────────┘ ◀── reply + action cards  │   ▼  │ tool results (JSON)                │
          │                                       │ ai/tools.py  validate args (Pydantic)      │
          │ POST /ai/actions/{id}/confirm         │   create · search · update ·               │──▶ transactions
          └─────────────────────────────────────▶ │   propose-delete · summary                 │    transaction_audit
                                                  │   → ledger services (ownership, idempotency,│    ai_conversations
                                                  │     versions, audit) — same as the app     │    ai_turns
                                                  │ ai/llm.py  ── HTTPS ──▶ NVIDIA NIM model     │    ai_pending_actions
                                                  └───────────────────────────────────────────┘
```

| File | Role |
|---|---|
| `backend/app/ai/llm.py` | The only code that talks to the model provider (NVIDIA NIM, OpenAI-compatible API). Translates to and from the orchestrator's block format. Maps provider errors to a safe `LLMUnavailable`. |
| `backend/app/ai/orchestrator.py` | The agent loop and system prompt. At most `AI_MAX_TOOL_ROUNDS` (6) model↔tool round trips per message. |
| `backend/app/ai/tools.py` | The five tools: JSON schemas for the model, strict argument models, and execution through the ledger services. |
| `backend/app/ai/store.py` | Conversation history, chat-request replay records, and deletions waiting for a tap. Also data export and account-deletion hooks. |
| `backend/app/ai/router.py` | HTTP endpoints. |
| `mobile/app/(tabs)/ask.tsx` | The chat screen. |

## What happens for one message

1. **Receive.** `POST /ai/chat` authenticates the bearer token. The user is taken from the session only; the body cannot name a user. Then:
   - If this `Idempotency-Key` was already answered, the stored answer is returned and the model is not called again.
   - A per-user rate limit applies (20 messages a minute).
2. **Context.** The last 12 messages of the conversation are loaded. Each earlier assistant message carries a short `[results: …]` note with the transaction ids it touched, so "change that to 350" can be resolved.
3. **Ground facts.** A second system block gives today's date in the user's timezone, the currency, the expense category names and the account names.
4. **Decide.** The model replies with text (an answer or a clarifying question) or with tool calls.
5. **Validate.** Each tool call is checked against its strict Pydantic model:
   - Unknown fields are rejected, so the model can't pass `user_id`.
   - Amounts are checked with the same `to_minor` the app uses: they are rejected, never rounded.
   - Future dates are rejected.
   - A rejected call comes back to the model as an error result, and nothing is written.
6. **Execute.** The tool calls the ledger service with the authenticated user. Ownership, category and account rules, idempotency, optimistic concurrency and the audit log apply exactly as for a manual entry. The audit actor is `ai_agent`.
7. **Verify.** The tool result is built from the document the service returned. The same data becomes an **action card** for the app.
8. **Respond.** The loop repeats until the model answers in text, or the round limit is reached. The reply, the cards and a history note are saved.

If the model fails *after* something was saved, the reply is written from the stored results ("Saved: Groceries (500.00 INR)…") and marked `degraded`, so a real save is never hidden. If it fails before anything happened, the app gets `503 ai_unavailable` and nothing was changed.

## The five tools

| Tool | What it does | Safety rules |
|---|---|---|
| `create_expense` | Saves one expense (`source: ai_agent`). Takes the amount (required), plus optional category, title, merchant, date, account and notes. | Amount checked exactly. The category must be one of the user's own. Idempotency key `ai:<chat key>:<n>`, so a retried message can't save twice. Possible duplicates are reported. |
| `search_transactions` | Text, type, category, date range, amount range, sort, up to 10 results. | Always scoped to `{user_id, is_deleted: false}` by the shared search service. |
| `update_transaction` | Changes amount, title, category, merchant, date or notes of **one** expense or income. | Target: an id from an earlier result, or match details. Several matches → returns candidates and **changes nothing**. Uses `expected_version`, so a stale read gives `version_conflict`, not an overwrite. Transfers and refunds are refused (edit them in the app). |
| `delete_transaction` | **Proposes** a deletion. | Never deletes. It stores a pending action (10-minute expiry) and returns a confirmation card. Only `POST /ai/actions/{id}/confirm`, sent by the user's tap, deletes. That request uses the version read when the deletion was proposed, so an entry edited in the meantime is not deleted. Expenses with linked refunds are refused. |
| `get_spending_summary` | Spending (expenses − refunds), income, net cash flow, per-category spending, an optional comparison with the previous period, and the biggest expenses. | All sums are done by MongoDB in integer minor units; the model only quotes them. Per-category values always add up to the total (tested). Transfers and pending entries are excluded, and only the user's currency is counted. |

Periods: `today`, `yesterday`, `this_week` (Monday to today), `last_week`, `this_month` (compared with the same days last month), `last_month`, `this_year`, `last_30_days`, and `custom` (up to one year).

## HTTP API

| Method & path | Body | Result |
|---|---|---|
| `POST /api/v1/ai/chat` | `{message, conversation_id?}` + header `Idempotency-Key` (8–80 chars) | `{conversation_id, reply, actions[], degraded, idempotent_replay}` |
| `POST /api/v1/ai/actions/{id}/confirm` | – | `{status: "deleted", transaction_id, already_done}`. Gives 409 if expired, cancelled or changed, and 404 for another user's action. |
| `POST /api/v1/ai/actions/{id}/cancel` | – | `{status: "cancelled"}` |

Action card types: `transaction_created`, `transaction_updated`, `transactions_found`,
`choose_transaction`, `confirm_delete`, `spending_summary`.

## Model provider

- **NVIDIA NIM**, through its OpenAI-compatible endpoint `https://integrate.api.nvidia.com/v1`, using the `openai` Python package.
- The default model is `qwen/qwen4-35b-a3b`. When the provider was chosen, it was the fastest model available to the project's key that handled the two-expense tool-calling check correctly.
- Any NIM chat model with tool calling can be set with `AI_MODEL`. `meta/llama-3.3-70b-instruct` was retired by NVIDIA on 2026-08-26.

| Variable (backend/.env) | Default | Meaning |
|---|---|---|
| `NVIDIA_API_KEY` | – (required) | Key from build.nvidia.com. Never commit it. Without it the chat answers `503 ai_unavailable`. |
| `AI_MODEL` | `qwen/qwen4-35b-a3b` | NIM model id |
| `AI_BASE_URL` | `https://integrate.api.nvidia.com/v1` | OpenAI-compatible endpoint |
| `AI_TEMPERATURE` | `0.2` | Kept low, so the model picks tools consistently |
| `AI_MAX_TOOL_ROUNDS` | `6` | Hard limit per message |
| `AI_HISTORY_MESSAGES` | `12` | Context sent to the model |
| `AI_MESSAGES_PER_USER_PER_MINUTE` | `20` | Rate limit |

**Privacy note.** Each message is sent to NVIDIA's hosted API, together with the user's category and account names and the tool results it needs (titles, amounts, dates). Nothing else from the ledger is sent.

## Not included (by design, per the MVP scope)

No long-term or semantic memory (only the last 12 messages of the current conversation), no
OCR/PDF/audio, no bank integration, no multiple agents, no budgets or forecasting, and no investment
advice.
