# Testing

## Backend (`backend/`)

```powershell
cd backend
.venv\Scripts\python -m pytest                      # everything
.venv\Scripts\python -m pytest -m unit              # no database needed
.venv\Scripts\python -m pytest -m "security or accounting"
.venv\Scripts\python -m ruff check app tests
```

| Marker | Folder | What it covers |
|---|---|---|
| `unit` | `tests/unit` | Money conversion (precision, overflow, full-width digits), password policy, token hashing, recurrence date maths and ledger rule helpers. |
| `integration` | `tests/integration` | The full API through FastAPI's TestClient: auth lifecycle, profile and preferences, accounts, privacy export and deletion, ledger CRUD, refunds, transfers, search, duplicates and recurring rules. |
| `security` | `tests/security` | Cross-user access to every resource, protected fields, NoSQL-injection payloads, refresh-token reuse and races, brute-force and per-IP limits, concurrent idempotent creates, edits and refunds, and read-only audit. |
| `accounting` | `tests/accounting` | Accounting rules 1–10, separation by currency, database-validator invariants, and rollback when a write fails mid-transaction. |
| `performance` | `tests/performance` | 20,000 entries (`PERF_TXN_COUNT`): latency budget (`PERF_BUDGET_MS`), index use checked with explain (no COLLSCAN), and 40 concurrent creates with retries. |

### The isolated test database

All tests except `unit` need `MONGODB_URI` in `backend/.env`. Without it they are **skipped**, never
faked.

- Each run creates a database named `<MONGODB_TEST_DB>_<random>_test`. The suite refuses to run against
  any name that doesn't end in `_test`.
- It applies the migrations to that database and drops it at the end. Your development database is
  never touched.
- Atlas is a replica set, so multi-document transactions are tested for real.

> Use a development cluster, not one that holds production data.

## Mobile (`mobile/`)

```powershell
cd mobile
npx jest                       # both projects
npx jest --selectProjects ios
npx jest --selectProjects android
npx tsc --noEmit               # strict typecheck, including tests
npx expo export --platform android --platform ios --output-dir $env:TEMP\et-export   # production bundle check
```

Every test file runs twice, once under `jest-expo/ios` and once under `jest-expo/android`. Native modules
(secure store, crypto, NetInfo, SQLite, router) are replaced with test doubles in `jest.setup.ts`.

| File | What it covers |
|---|---|
| `money.test.ts` | Decimal → minor units for 0-, 2- and 3-decimal currencies. Rejects values that would need rounding, plus exponent notation, full-width digits and NaN/Infinity. Checks the maximum and the 2^53 limit, Indian vs international grouping, and round trips. |
| `client.test.ts` | Bearer and Idempotency-Key headers, query encoding, the error envelope, network errors (never a false success), one refresh shared by concurrent 401s, token rotation, a rejected refresh signing the user out, and no request sent without a session. |
| `syncEngine.test.ts` | A draft is never committed before the server confirms. A retry reuses the same key. Answers sorted into retryable / failed / stop-for-auth. Oldest drafts go first. Concurrent triggers produce one run. Recovery after the app is killed. Editing a draft issues a new key. Synced drafts are pruned. |
| `syncProvider.test.tsx` | Online save versus offline queue. A queued draft reuses the key of the failed request. A rejected entry is never queued. |
| `forms.test.ts` | Payloads for all four types, transfer rules, linked refunds, date and time validation, draft round trips, patch diffs, and timezone-aware "today" and month ranges. |
| `components.test.tsx` | Accessibility roles, labels and states. The decimal keypad. Signed amounts per type. The delete confirmation only acts on an explicit tap. |
| `screens.test.tsx` | Expense entry using the default account. Invalid amounts blocked before any request. A double tap submits once. The offline path says "not in ledger". Server validation errors are shown. The transfer two-account rule. Duplicate warnings. Delete with confirmation, version and linked refunds. Version conflicts reported. Sign-in and the unverified-email path. |

### Not covered by automated tests

- Running on a real device or emulator, and the native modules themselves (Keychain/Keystore, SQLite).
- End-to-end tests of the mobile app against a live backend. No E2E framework (Detox or Maestro) is
  installed yet.
- Visual and layout regressions, and checks with real screen readers (VoiceOver, TalkBack).

## AI assistant tests
| File | What it proves |
|---|---|
| `backend/tests/unit/test_ai_orchestrator.py` | The loop with a scripted fake model. Covers missing-amount clarification, several expenses in one message, follow-up history, round limit, refusal and max-tokens, a degraded reply after a save, and argument validation (bad amounts, future dates, unknown tools, extra fields such as `user_id`). Also covers period bounds. |
| `backend/tests/unit/test_ai_llm_adapter.py` | Translation to and from NVIDIA's OpenAI-compatible format, unparseable tool arguments, finish reasons, and a missing key reported as `not_configured`. |
| `backend/tests/integration/test_ai_assistant.py` | Real tools against the test database, with a scripted model. Covers create/search/update/delete, ambiguity, the version conflict, delete only after confirm, cross-user isolation, failure reporting, idempotent replays, follow-ups, and summary totals equal to the ledger. |
| `backend/tests/integration/test_ai_live.py` | **Opt-in** (`RUN_LIVE_AI=1`): runs the demo script against the real NVIDIA model and checks what was actually stored. Each run uses NVIDIA quota. |
| `mobile/__tests__/ask.test.tsx` | Chat screen on both iOS and Android presets: suggestions, cards, retry with the same key, single in-flight send, delete only on tap, Keep, stale delete, choices, summary, and the AI-unavailable error. |
