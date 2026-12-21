# Security, authorization & privacy

## Authorization model and data isolation
* **Identity** comes only from the verified session (`get_auth` dependency → `AuthContext`). Request
  bodies reject unknown fields, so a client can't even send `user_id`.
* **Ownership is part of every query**, not a check after loading: `find_one({"_id": id, "user_id": me})`.
  A resource owned by someone else is therefore indistinguishable from a missing one (`404`), which
  closes IDOR / existence oracles.
* **References are validated with the same rule** inside the write transaction: account, counter account,
  category (system or own), payment method, original expense for refunds, linked account of a payment
  method. Using another user's id anywhere → 404, nothing written.
* **Single write path** per domain (service modules). Routers never touch collections directly for writes.
* There are no roles/admin endpoints in Modules 1–2, so there is no privilege to escalate; system
  categories are read-only (`403`).

## API hardening
| Control | Implementation |
|---|---|
| Input validation | Pydantic strict models, length limits, enums, NFKC + control-char stripping, decimal-string money, aware datetimes |
| NoSQL injection | typed fields (an object where a string is expected → 422); user search text is `re.escape`d; no `$where`/JS; filters built server-side |
| Output | explicit response models — internal fields (hashes, fingerprints, search text) are never serialised |
| Rate limiting | per-IP on auth endpoints; per-identity login & re-auth failures; per-email resend / reset / "account exists" notices; export 5/h |
| CORS | disabled unless `CORS_ALLOWED_ORIGINS` is set (mobile apps don't need it); no credentials |
| Request size | 1 MB, including chunked bodies |
| Headers | nosniff, DENY framing, no-referrer, CSP `default-src 'none'`, COOP/CORP, `Cache-Control: no-store`, HSTS in production |
| Errors | uniform envelope; validation errors never echo input; 500s are generic; stack traces only in server logs |
| Logging | JSON logs with request id; keys like password/token/secret/authorization/cookie/uri are redacted; emails masked |
| Secrets | `.env` git-ignored; settings validated at startup (production refuses dev email, weak argon2, disabled verification) |

## Privacy controls
* Preferences hold privacy toggles: `analytics_opt_in`, `ai_personalization_opt_in` (both default **off**),
  `hide_amounts_on_home`. They are stored now so later modules (analytics, AI memory) must honour them.
* Session list exposes only a coarse IP prefix (`a.b.c.0`) and device label.
* Security audit events store redacted metadata only.

## Data export
`GET /users/me/export` (re-auth within 10 min, 5/hour) streams a single JSON document:
`{format_version, generated_at, user_id, sections:{user, sessions, security_events, financial_accounts,
categories, payment_methods, transactions (incl. soft-deleted), recurring_rules, transaction_audit}}`.
Sections come from the lifecycle registry, so new modules add their data automatically. Password and token
hashes and idempotency fingerprints are stripped. Rows are streamed with cursors (bounded memory).

## Account deletion lifecycle

```mermaid
sequenceDiagram
  participant App
  participant API
  App->>API: POST /users/me/deletion-request {password}
  API-->>App: confirmation_token (10 min), phrase, scope, retention notice
  App->>API: POST …/confirm {token, "DELETE MY ACCOUNT"}
  API->>API: Phase 1 (one txn): consume token (must belong to this user),<br/>status=pending_deletion, revoke ALL sessions
  API->>API: Phase 2: every registered deleter (ledger → accounts → identity),<br/>then delete the user document, write anonymous tombstone
  API-->>App: receipt {deleted_user_ref, deleted_records{…}}
```
* **Scope:** profile, preferences, credentials, sessions, one-time tokens, security events, tracking
  accounts, custom categories, payment methods, all transactions (live and soft-deleted), audit history,
  recurring rules. System default categories are shared and unaffected.
* **Explicit confirmation:** password + short-lived token + typed phrase; a token minted for another
  account can't be used.
* **Atomicity & recovery:** the account is unusable from the end of phase 1. Phase 2 deleters are
  idempotent; if the process dies midway, `python -m app.cli resume-deletions` completes it.
* **Retention / backups:** data is removed from the live database immediately. MongoDB Atlas backups
  (if enabled on the cluster) still contain it until they age out under the backup policy configured in
  Atlas; we do not edit backups. This is stated to the user in the deletion response. A tombstone
  audit event with a truncated SHA-256 of the user id (no personal data) is retained.
* **Extension contract:** any module that stores user data must call `core.lifecycle.register(...)` with an
  exporter and an idempotent deleter. External resources (files) must be deleted or queued durably by that
  deleter.

## Security review summary (current state)
| Severity | Finding | Status |
|---|---|---|
| Medium | No MFA / passkeys | Not in scope; recommended before GA |
| Medium | Audit collections are protected by the application only (no DB-level immutability; same DB user) | Recommend a separate restricted DB role or Atlas audit for production |
| Medium | Account lockout can be triggered by an attacker who knows an email (15 min) | Accepted trade-off; consider CAPTCHA/step-up after N failures |
| Low | Client IP is the direct peer; behind a proxy it must be configured (`--proxy-headers --forwarded-allow-ips`) | Deployment checklist |
| Low | Dev outbox writes reset/verify links to local disk | Development only; refused in production |
| Low | Offline drafts are stored unencrypted in the app's private SQLite DB | Documented in mobile.md; tokens use the OS keychain/keystore |
