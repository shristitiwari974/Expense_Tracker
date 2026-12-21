# Authentication & sessions (Module 1)

## Registration and email verification

```mermaid
sequenceDiagram
  participant U as App
  participant API
  participant DB
  participant M as Email provider
  U->>API: POST /auth/register {email, password, display_name, currency?, timezone?}
  API->>API: per-IP rate limit, password policy
  alt email already registered
    API->>M: "someone tried to sign up" notice (rate limited)
  else new
    API->>DB: txn: insert user (unverified) + one-time token hash (24h) + audit
    API->>M: verification link expensetracker://verify-email?token=… (and pasteable code)
  end
  API-->>U: 202 same generic message in both cases
  U->>API: POST /auth/verify-email {token}
  API->>DB: atomically mark token used (unused, unexpired, purpose) and set email_verified_at
  API-->>U: 200
```
* Tokens: 256-bit `secrets.token_urlsafe`; only SHA-256 hashes are stored; single use (atomic
  `find_one_and_update` on `used_at: null`); expire; issuing a new token invalidates older unused ones.
* Login is refused (`403 email_not_verified`) until verified — revealed only after the correct password,
  so it is not an enumeration oracle. Completing a password reset also proves mailbox ownership and
  verifies the email.

## Login and session lifecycle

```mermaid
stateDiagram-v2
  [*] --> Active: login (new session minted server-side)
  Active --> Active: refresh (rotate access + refresh tokens)
  Active --> Revoked: logout / revoke one / revoke others / password change (others) / password reset (all) / refresh-token reuse / account deleted / session cap
  Active --> Expired: refresh idle 30 days or absolute 90 days
  Revoked --> [*]
  Expired --> [*]
```
* `POST /auth/login` → `{access_token at_…, refresh_token rt_…, session_id, *_expires_at}`.
* Access token 15 min; refresh token sliding 30 days capped at 90 days absolute.
* Every request hashes the bearer token and loads the session + user: revoked/expired sessions and
  inactive users are rejected immediately (no stale JWT window).
* **Refresh rotation** is a compare-and-swap on the current refresh hash; only one concurrent refresh can
  win. A previously-rotated token presented again:
  * within 30 s → `401 refresh_superseded` (benign race; session kept),
  * later → treated as theft: the session is revoked and `auth.refresh_reuse_detected` is audited.
* **Session fixation**: impossible — no client-supplied identifier ever becomes a credential; each login
  creates a fresh random session.
* Max 20 active sessions per user; the oldest are revoked beyond that.
* `GET /auth/sessions` shows device name, platform, coarse IP prefix (`a.b.c.0`), created/last seen.

## Brute-force protection
* Per-IP fixed window on every auth endpoint (default 30/min).
* Per-identity failure window (default 8 failures / 15 min), keyed by SHA-256 of the normalised email,
  applied identically to existing and non-existing emails; while locked, even the right password gets
  `429` with `Retry-After`.
* Constant-ish timing: a dummy argon2 verification runs when the email doesn't exist.
* Trade-off: an attacker can lock a known email for 15 minutes (documented; see limitations).

## Password recovery

```mermaid
sequenceDiagram
  participant U as App
  participant API
  U->>API: POST /auth/forgot-password {email}
  API-->>U: 202 generic (link sent only if account exists; 3/hour/email)
  U->>API: POST /auth/reset-password {token, new_password}
  API->>API: validate policy BEFORE consuming token
  API->>API: txn: consume token, set hash, revoke ALL sessions,<br/>invalidate other reset tokens, audit
  API-->>U: 200 → user signs in again
```
Reset links expire after 30 minutes. `POST /auth/change-password` (signed in) requires the current
password and revokes all *other* sessions; a security notice email is sent in both cases.

## Re-authentication
Sensitive operations require a password check within the last 10 minutes
(`POST /auth/reauthenticate`): data export, and account deletion (which re-checks the password itself).

## Passwords
argon2id (argon2-cffi; production floor time_cost ≥ 2, memory ≥ 19 MiB enforced at startup), NFKC
normalised, 10–128 chars, not repetitive, not a common password, must not contain the email local part
or display name. Hashes are upgraded on login if parameters change. Passwords are never logged or
echoed (validation errors never include submitted input).

## Email delivery
`EmailSender` interface with `SmtpSender` (success only when the SMTP server accepts the message) and
`DevOutboxSender` (development only — writes `.eml` files, reports `delivered=False`). Settings refuse
`dev_outbox` when `APP_ENV=production`.
