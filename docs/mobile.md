# Mobile app (Android + iOS)

One Expo / React Native codebase (`mobile/`) builds both apps. Android and iOS share every screen, the
same API client and the same backend. Neither platform has its own database, financial rules or sign-in.

```
Android app ─┐                          ┌─ Financial services (FastAPI)
             ├── HTTPS JSON /api/v1 ────┤
iOS app ─────┘                          └─ MongoDB Atlas ledger (single source of truth)
```

**Stack:** Expo SDK 58, React Native 0.88, expo-router (file-based navigation), TanStack Query (server
state), expo-secure-store (session tokens), expo-sqlite (offline drafts), NetInfo (connectivity),
jest-expo + Testing Library.

## Folder layout

| Path | What lives there |
|---|---|
| `app/` | Screens; the file path is the route (expo-router). |
| `app/(auth)/` | Sign in, create account, verify email, reset password. |
| `app/(tabs)/` | The five tabs: Home, Activity, Ask AI, Reports, Profile. |
| `app/transaction/` | New entry (modal), detail, edit. |
| `app/manage/` | Accounts, categories, payment methods, recurring rules. |
| `app/settings/` | Preferences, security (password and devices), privacy (export and delete). |
| `app/drafts.tsx` | Offline drafts: their state, retry, edit or discard. |
| `src/api/` | HTTP client, typed endpoints, and response types that mirror the backend schemas. |
| `src/auth/` | Session provider and secure token store. |
| `src/offline/` | Sync engine (pure logic), SQLite draft store, and the provider that connects them. |
| `src/money.ts` | Exact amount parsing and formatting (integer minor units, no floats). |
| `src/forms.ts` | Turns a form into an API payload (pure functions, unit-tested). |
| `src/ui/` | Design tokens (light and dark) and accessible UI building blocks. |

## What the backend decides, and what the phone decides

The phone validates input only to give quick feedback. The backend re-validates everything and is the
only authority on amounts, ownership, refund limits, totals and duplicates.

- **Amounts** are sent as decimal **strings** (`"250.50"`) and come back as `amount_minor` integers.
  `src/money.ts` never does floating-point arithmetic on money. It rejects input that would need
  rounding (for example `10.999` INR) rather than changing the number the user typed.
- **Totals** on Home and Reports come straight from `GET /transactions/summary`. The app never adds up
  amounts itself.
- **The user id** never travels in a request. The server identifies the user from the bearer token.

## Sessions

- Access and refresh tokens are stored only in `expo-secure-store` (iOS Keychain, Android Keystore),
  with `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY`. They are never put in SQLite, AsyncStorage or logs.
- **Expired access token (401 `session_expired`):** the client makes one refresh call that every
  waiting request shares, saves both rotated tokens, then retries the original request once.
- **Refresh rejected (reused, revoked or expired):** the tokens are cleared, and the user is signed out
  and told why.
- **Starting the app offline:** if the server can't be reached but tokens exist, the app opens from the
  last profile it saved. Anything that needs the server shows an error or saves a draft.
- **Sign out:** revokes the session on the server and clears tokens, cached queries and offline drafts.
  The sign-out confirmation warns first if any drafts have not synced.

## Offline drafts and sync

A draft is **never** treated as a saved transaction. The app shows one of four states:

| State | Label in the app | Meaning |
|---|---|---|
| `local` | Saved on this device | Not in the ledger yet. It will be sent again automatically. |
| `syncing` | Synchronizing… | A request is in flight. |
| `synced` | Synced to your ledger | The server answered 2xx and returned the ledger id. |
| `failed` | Sync failed — needs review | The server rejected it (4xx). It is kept for the user to edit or discard. |

The rules (`src/offline/syncEngine.ts`):

1. **Online saves don't create drafts.** "Save" first tries the API directly. A draft is made only when
   the request fails at the **network** level (no connection, or a timeout).
2. **One idempotency key for the draft's whole life.** The draft keeps the key of the request that
   failed. If the server did commit before the connection dropped, the retry replays the original record
   (HTTP 200 `idempotent_replay`) instead of creating a duplicate.
3. **When sync runs:** when the app regains connectivity, when it returns to the foreground, at launch,
   and when the user taps "Sync now". Only one run happens at a time; a second trigger joins the run
   already in progress.
4. **How each answer is handled:**

   | Server answer | What happens |
   |---|---|
   | Network error, 5xx or 429 | Stays `local` and is retried later with the same key. |
   | 422, 409 or 404 | Becomes `failed`, and its payload is kept. |
   | 401 | Sync stops and the user is asked to sign in. |

5. **If the app was killed during sync**, a draft left in `syncing` goes back to `local` at the next
   launch. It is then resent with its original key.
6. **Only `failed` drafts can be edited.** A `local` draft may already be committed (for example, if the
   connection timed out after the server saved it). Editing it would need a new key and could create a
   duplicate, so the app allows only discarding it, with a warning to check Activity first.
7. **Cleanup:** synced drafts are removed from the device after 24 hours.

Drafts are stored in the app's private SQLite database. They contain only what the user typed for the
entry, never credentials.

## Screens and flows

| Flow | Screen(s) | Notes |
|---|---|---|
| Register, verify, sign in, reset password | `(auth)/*` | The device's timezone is sent at registration. Unverified users are sent to the Verify screen. |
| Quick expense | Home → **+ Add entry** | Only the amount is required. The default account is preselected, and the date and time default to now in the user's timezone. Details are under **More details**. |
| Income / transfer / refund | Same form, segmented control | A transfer requires two different accounts and has no category. |
| Refund linked to an expense | Detail → **Record a refund** | Shows how much can still be refunded. The server enforces the cap. |
| Duplicate warning | After saving | Shows the matching entries and the reasons. The user can keep both or review the new entry. |
| Search and filter | Activity | Text search, type chips, and filters for category, account, date range, amount range and sort order. Results load page by page (cursor paging) and are grouped by day. |
| Edit | Detail → Edit | Sends only the changed fields plus `version`. A 409 conflict is shown with a Reload button, and nothing is overwritten. |
| Delete | Detail → Delete | A confirmation shows the entry and warns about linked refunds, which are deleted along with it. |
| Change history | Detail → Show change history | Read-only. It comes from the server's audit log. |
| Accounts, categories, payment methods | Profile → Money setup | Accounts and payment methods are deactivated, not deleted. Categories are archived. Built-in categories are read-only. |
| Recurring | Profile → Recurring | Rules only remind. An entry is posted only when the user taps **Record**, and recording the same date twice is rejected by the server. |
| Preferences, security, privacy | Profile → Account | Currency, number and date format, timezone, theme, notifications and privacy toggles. Password change, signed-in devices, data export (via the share sheet) and account deletion (typed confirmation phrase). |
| Ask AI | Tab | Chat with the assistant ([ai-assistant.md](ai-assistant.md)). The tab shows suggested questions, user and AI bubbles, a "Working on it…" indicator, and these cards: saved, updated, found, "which one?" choices, delete confirmation (Delete / Keep) and spending summary. A failed send says nothing was saved, and **Retry** reuses the same idempotency key. There is no offline queue for chat. After a save or delete, Home and Activity refresh. |
| Reports | Tab | Monthly totals from the summary endpoint. Charts and budgets belong to the Reports & Analytics module. |

## Accessibility

- Every interactive element has a role and an accessible label. Buttons also report disabled and busy
  states.
- Touch targets are at least 44–48 pt.
- Errors are announced with `accessibilityLiveRegion`.
- Amounts use tabular figures. The type of an entry is shown by sign and wording, not by colour alone.
- Light and dark themes follow the device setting or the user's preference.

## Running on devices

```powershell
cd mobile
npm install
npx expo start
```

| Target | API base URL (`EXPO_PUBLIC_API_BASE_URL` or `app.json` `extra.apiBaseUrl`) |
|---|---|
| Android emulator | `http://10.0.2.2:8000` (the default) |
| iOS simulator | `http://localhost:8000` |
| Physical phone | `http://<your PC's LAN IP>:8000`. Start the API with `--host 0.0.0.0`, and the phone must be on the same network. |

Release builds must use **HTTPS**. Android blocks plain-text HTTP by default, and iOS App Transport
Security requires TLS. Build with EAS (`eas build -p android|ios`); iOS builds run in the cloud, so no Mac
is needed. The bundle identifier and package name in `app.json` are placeholders
(`com.example.expensetracker`) and must be changed before publishing.

## Platform verification status

| Check | Android | iOS |
|---|---|---|
| Jest suite (separate `jest-expo/android` and `jest-expo/ios` projects) | 91/91 passed | 91/91 passed |
| Production JS bundle (`expo export`) | Builds | Builds |
| TypeScript strict typecheck | 0 errors (shared code) | 0 errors (shared code) |
| Run on a real device or emulator against a live backend | **Not done** | **Not done** |

The Jest tests run React Native in Node with the platform presets. They do not replace running the app
on a device or emulator, which has not been done.
