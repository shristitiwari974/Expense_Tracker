# Known limitations & open decisions

## Blocked by missing decisions
| Topic | What's needed | Current behaviour |
|---|---|---|
| Recurring auto-posting | Choose a scheduler (cron, cloud scheduler, worker) and whether auto-posting is opt-in per rule | User taps "Record now" on due items; `python -m app.cli post-due-recurring` is the integration point; nothing runs automatically |
| Email provider | SMTP/API provider credentials for production | Dev outbox files in development; production refuses to start without SMTP |
| Cross-currency transfers / FX | Exchange-rate source and rules | Rejected with `currency_mismatch` |
| Push notifications | Provider + product rules (Module "notifications") | Preferences stored only |
| Hosting / deployment | Platform, TLS termination, proxy config, Atlas backup policy | Not deployed |
| Web frontend | Whether a browser client is wanted (Module 1 spec listed web screens; Module 2 made mobile primary) | Not built; API is cookie-free bearer auth. A browser client would need cookie + CSRF support added |
| Budgets / reports | Scheduled as Module 7 (System G) per architecture; Phase-1 roadmap mentions "basic" ones | Only the deterministic period summary needed by Home |

## Known limitations
* Free-text search is a substring scan within one user's index range; fine for tens of thousands of entries
  per user, Atlas Search recommended beyond that.
* No MFA/passkeys; no CAPTCHA; per-email lockout can be triggered by someone who knows the address.
* Audit immutability is enforced by the application (no endpoints), not by database permissions.
* Account deletion removes live data; Atlas backups (if enabled) retain it until they expire.
* Offline drafts are stored in the app sandbox's SQLite database without additional encryption.
* Category hierarchy (sub-categories) and per-user hiding/reordering of the 18 default categories are not
  implemented (defaults are shared and read-only).
* Accounts have no balances by design (tracking labels only).
* iOS builds require macOS/Xcode or EAS cloud build; not built on this Windows machine. Android builds need
  Android Studio/SDK; not installed here. Mobile tests run under Jest with the iOS and Android presets,
  not on devices.
* The mobile app has not been run on a device, emulator or simulator, or against a live backend. Its
  checks so far are the Jest suites, a strict typecheck and the production JavaScript bundle (`expo export`).
* **AI assistant**
  * It only handles expenses (create, update and delete) plus search and summaries. Income, transfers and refunds are managed in the app.
  * Its memory is limited to the last 12 messages of the current chat. There is no long-term memory.
  * Messages go to NVIDIA's hosted API, so answer quality and speed depend on the chosen NIM model and NVIDIA's free-tier rate limits.
  * The model can misread a request. Every write is validated and shown as a card, and deleting needs a tap, but an expense saved with the wrong category still has to be corrected by the user.
* Hindi is stored as a UI preference, but the screens are not translated yet.
* Date and time entry uses typed `YYYY-MM-DD` / `HH:MM` fields. No native date picker is installed yet.
* `mobile/.npmrc` sets `legacy-peer-deps=true`, which was added when the project was scaffolded. Review
  whether it is needed before release.
* `app.json` uses placeholder app IDs (`com.example.expensetracker`). Choose real ones before publishing.
* Release builds need the API on HTTPS. Plain HTTP works only for local development.
