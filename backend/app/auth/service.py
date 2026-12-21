"""Authentication service: registration, verification, login, sessions, password recovery.

Session model (opaque bearer tokens, designed for the mobile apps):
  * access token  - 15 min, sent as `Authorization: Bearer at_...`
  * refresh token - rotated on every use; sliding 30-day expiry capped by a 90-day absolute expiry.
  * Only SHA-256 hashes of tokens are stored. A presented refresh token that was already rotated is
    treated as theft (session revoked) unless it arrives inside a short grace window, which covers
    two concurrent refreshes from the same device.
Session fixation is impossible: tokens are always minted server-side at login; nothing the client
sends before authentication becomes a session credential.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from pymongo import ReturnDocument
from pymongo.client_session import ClientSession
from pymongo.errors import DuplicateKeyError

from app.config import get_settings
from app.core import audit, ratelimit
from app.core.email import OutgoingEmail, send_email
from app.core.errors import (
    AppError,
    Conflict,
    Forbidden,
    ReauthRequired,
    ServiceUnavailable,
    Unauthenticated,
    ValidationFailed,
)
from app.core.logging import log_event
from app.core.security import (
    dummy_password_hash,
    generate_token,
    hash_password,
    hash_token,
    normalize_email,
    password_needs_rehash,
    password_problems,
    verify_password,
)
from app.core.util import new_id, utcnow
from app.db import get_db, run_in_transaction
from app.users.preferences import default_preferences

ABSOLUTE_SESSION_DAYS = 90
LAST_SEEN_WRITE_INTERVAL = timedelta(minutes=5)

GENERIC_REGISTER_MESSAGE = (
    "If this email can be registered, we've sent a verification link to it. Check your inbox."
)
REGISTERED_NO_EMAIL_MESSAGE = "Account created. You can sign in now."
GENERIC_RESET_MESSAGE = "If an account exists for this email, we've sent password reset instructions."
GENERIC_RESEND_MESSAGE = "If this account needs verification, we've sent a new link."


@dataclass
class AuthContext:
    user: dict[str, Any]
    session: dict[str, Any]

    @property
    def user_id(self) -> str:
        return self.user["_id"]

    @property
    def session_id(self) -> str:
        return self.session["_id"]


@dataclass
class IssuedTokens:
    session_id: str
    access_token: str
    access_expires_at: datetime
    refresh_token: str
    refresh_expires_at: datetime


# ---------------------------------------------------------------- helpers

def _link(path: str, token: str) -> str:
    return f"{get_settings().app_link_base}{path}?token={token}"


def _issue_one_time_token(user_id: str, purpose: str, ttl: timedelta, session: ClientSession | None = None) -> str:
    db = get_db()
    now = utcnow()
    # Only one live token per purpose: older unused tokens are invalidated when a new one is issued.
    db.one_time_tokens.update_many(
        {"user_id": user_id, "purpose": purpose, "used_at": None},
        {"$set": {"used_at": now, "invalidated": True}},
        session=session,
    )
    raw = generate_token()
    db.one_time_tokens.insert_one({
        "_id": new_id(), "user_id": user_id, "purpose": purpose, "token_hash": hash_token(raw),
        "expires_at": now + ttl, "used_at": None, "created_at": now, "purge_at": now + ttl + timedelta(days=7),
    }, session=session)
    return raw


def _consume_one_time_token(raw: str, purpose: str, session: ClientSession | None = None) -> dict[str, Any]:
    """Atomically mark a token used. Raises for unknown / expired / already-used tokens."""
    if not isinstance(raw, str) or not (16 <= len(raw) <= 128):
        raise AppError("This link is invalid or has expired.", code="invalid_token")
    now = utcnow()
    doc = get_db().one_time_tokens.find_one_and_update(
        {"token_hash": hash_token(raw), "purpose": purpose, "used_at": None, "expires_at": {"$gt": now}},
        {"$set": {"used_at": now}},
        session=session,
        return_document=ReturnDocument.AFTER,
    )
    if not doc:
        raise AppError("This link is invalid or has expired.", code="invalid_token")
    return doc


def _ip_limit(ip: str | None) -> None:
    s = get_settings()
    ratelimit.hit("auth_ip", ip or "unknown", limit=s.auth_requests_per_ip_per_minute, window_seconds=60)


def _check_password_policy(password: str, email: str, display_name: str | None = None) -> None:
    problems = password_problems(password, email=email, display_name=display_name)
    if problems:
        raise ValidationFailed("Choose a stronger password.", details={"password": problems})


# ---------------------------------------------------------------- registration & verification

def register(*, email: str, password: str, display_name: str, currency: str, timezone: str,
             ip: str | None) -> str:
    _ip_limit(ip)
    email_norm = normalize_email(email)
    _check_password_policy(password, email_norm, display_name)
    db = get_db()
    email_enabled = get_settings().email_enabled
    existing = db.users.find_one({"email_normalized": email_norm}, {"_id": 1, "email": 1})
    if existing and not email_enabled:
        # Without email there is no private channel to tell the owner, so say so directly.
        audit.record("auth.register_existing_email", user_id=existing["_id"], ip=ip)
        raise Conflict("An account with this email already exists. Sign in instead.", code="email_taken")
    if existing:
        # Do not reveal that the address is taken; tell the owner instead (rate limited per address).
        try:
            ratelimit.hit("account_exists_mail", email_norm, limit=3, window_seconds=3600)
            send_email(OutgoingEmail(
                to=existing["email"], kind="account_exists",
                subject="Someone tried to sign up with your email",
                text="Someone tried to create an account with this email address. If it was you, sign in "
                     "or reset your password from the app. If not, you can ignore this message.",
            ))
        except AppError:
            pass
        audit.record("auth.register_existing_email", user_id=existing["_id"], ip=ip)
        return GENERIC_REGISTER_MESSAGE

    now = utcnow()
    user_id = new_id()
    pw_hash = hash_password(password)

    def txn(s: ClientSession) -> str | None:
        db.users.insert_one({
            "_id": user_id, "email": email.strip(), "email_normalized": email_norm, "password_hash": pw_hash,
            # With email disabled there is no way to verify, so the account counts as verified at sign-up.
            "email_verified_at": None if email_enabled else now,
            "status": "active", "password_changed_at": now, "last_login_at": None,
            "profile": {"display_name": display_name, "full_name": None, "onboarding_completed_at": None},
            "preferences": default_preferences(currency, timezone),
            "created_at": now, "updated_at": now, "version": 1,
        }, session=s)
        audit.record("auth.registered", user_id=user_id, session=s, ip=ip)
        if not email_enabled:
            return None
        return _issue_one_time_token(user_id, "verify_email", timedelta(hours=get_settings().email_verification_ttl_hours), s)

    try:
        token = run_in_transaction(txn)
    except DuplicateKeyError:
        if not email_enabled:
            raise Conflict("An account with this email already exists. Sign in instead.", code="email_taken") from None
        # Concurrent registration of the same address: same generic answer.
        return GENERIC_REGISTER_MESSAGE
    if token is None:
        return REGISTERED_NO_EMAIL_MESSAGE
    _send_verification(email.strip(), token)
    return GENERIC_REGISTER_MESSAGE


def _send_verification(to: str, token: str) -> None:
    send_email(OutgoingEmail(
        to=to, kind="verify_email", subject="Verify your email",
        text=f"Confirm your email address by opening this link in the app:\n\n{_link('verify-email', token)}\n\n"
             f"Or paste this code in the app: {token}\n\nThe link expires in "
             f"{get_settings().email_verification_ttl_hours} hours.",
    ))


def verify_email(token: str, ip: str | None) -> None:
    _ip_limit(ip)

    def txn(s: ClientSession) -> None:
        doc = _consume_one_time_token(token, "verify_email", s)
        now = utcnow()
        get_db().users.update_one(
            {"_id": doc["user_id"], "email_verified_at": None},
            {"$set": {"email_verified_at": now, "updated_at": now}, "$inc": {"version": 1}},
            session=s,
        )
        audit.record("auth.email_verified", user_id=doc["user_id"], session=s, ip=ip)

    run_in_transaction(txn)


def resend_verification(email: str, ip: str | None) -> str:
    _ip_limit(ip)
    email_norm = normalize_email(email)
    try:
        ratelimit.hit("resend_verify", email_norm, limit=3, window_seconds=3600)
    except AppError:
        return GENERIC_RESEND_MESSAGE
    user = get_db().users.find_one({"email_normalized": email_norm, "email_verified_at": None, "status": "active"})
    if user:
        token = _issue_one_time_token(user["_id"], "verify_email",
                                      timedelta(hours=get_settings().email_verification_ttl_hours))
        _send_verification(user["email"], token)
        audit.record("auth.verification_resent", user_id=user["_id"], ip=ip)
    return GENERIC_RESEND_MESSAGE


# ---------------------------------------------------------------- login / sessions

def _mint_session(user_id: str, *, device_name: str | None, platform: str | None, user_agent: str | None,
                  ip: str | None, session: ClientSession | None = None) -> IssuedTokens:
    s = get_settings()
    now = utcnow()
    access, refresh = "at_" + generate_token(), "rt_" + generate_token()
    absolute = now + timedelta(days=ABSOLUTE_SESSION_DAYS)
    refresh_exp = min(now + timedelta(days=s.refresh_token_ttl_days), absolute)
    access_exp = now + timedelta(seconds=s.access_token_ttl_seconds)
    sid = new_id()
    get_db().sessions.insert_one({
        "_id": sid, "user_id": user_id,
        "access_hash": hash_token(access), "access_expires_at": access_exp,
        "refresh_hash": hash_token(refresh), "refresh_expires_at": refresh_exp,
        "prev_refresh_hash": None, "refresh_rotated_at": None,
        "absolute_expires_at": absolute, "created_at": now, "last_seen_at": now,
        "reauthenticated_at": now,  # a fresh password login counts as recent authentication
        "revoked_at": None, "revoke_reason": None,
        "device_name": (device_name or "")[:80] or None, "platform": platform,
        "user_agent": (user_agent or "")[:200] or None,
        "ip_prefix": _ip_prefix(ip),
        "purge_at": absolute + timedelta(days=30),
    }, session=session)
    return IssuedTokens(sid, access, access_exp, refresh, refresh_exp)


def _ip_prefix(ip: str | None) -> str | None:
    """Store a coarse network prefix only (privacy): a.b.c.0 for IPv4, first 3 hextets for IPv6."""
    if not ip:
        return None
    if ":" in ip:
        return ":".join(ip.split(":")[:3]) + "::"
    parts = ip.split(".")
    return ".".join(parts[:3] + ["0"]) if len(parts) == 4 else None


def login(*, email: str, password: str, device_name: str | None, platform: str | None,
          user_agent: str | None, ip: str | None) -> IssuedTokens:
    s = get_settings()
    _ip_limit(ip)
    email_norm = normalize_email(email)
    # Per-identity failure limit applies to existing and non-existing emails alike (no enumeration).
    ratelimit.check("login_fail", email_norm, limit=s.login_max_failures_per_identity,
                    window_seconds=s.login_failure_window_seconds)
    db = get_db()
    user = db.users.find_one({"email_normalized": email_norm})
    ok = verify_password(user["password_hash"] if user else dummy_password_hash(), password)
    if not user or not ok:
        ratelimit.hit("login_fail", email_norm, limit=10**9, window_seconds=s.login_failure_window_seconds)
        audit.record("auth.login_failed", user_id=user["_id"] if user else None, ip=ip, reason="bad_credentials")
        raise Unauthenticated("Email or password is incorrect.", code="invalid_credentials")
    if user["status"] != "active":
        audit.record("auth.login_failed", user_id=user["_id"], ip=ip, reason="status_" + user["status"])
        raise Forbidden("This account is not active.", code="account_inactive")
    if s.email_enabled and s.require_verified_email_for_login and not user.get("email_verified_at"):
        raise Forbidden("Verify your email address before signing in.", code="email_not_verified")

    ratelimit.clear("login_fail", email_norm, window_seconds=s.login_failure_window_seconds)
    if password_needs_rehash(user["password_hash"]):
        db.users.update_one({"_id": user["_id"]}, {"$set": {"password_hash": hash_password(password)}})

    def txn(sess: ClientSession) -> IssuedTokens:
        tokens = _mint_session(user["_id"], device_name=device_name, platform=platform, user_agent=user_agent,
                               ip=ip, session=sess)
        db.users.update_one({"_id": user["_id"]}, {"$set": {"last_login_at": utcnow()}}, session=sess)
        _enforce_session_cap(user["_id"], sess)
        audit.record("auth.login_succeeded", user_id=user["_id"], session=sess, ip=ip,
                     session_id=tokens.session_id, platform=platform)
        return tokens

    return run_in_transaction(txn)


def _enforce_session_cap(user_id: str, sess: ClientSession) -> None:
    cap = get_settings().max_active_sessions_per_user
    active = list(get_db().sessions.find(
        {"user_id": user_id, "revoked_at": None}, {"_id": 1}, session=sess
    ).sort("created_at", -1).skip(cap).limit(500))
    if active:
        get_db().sessions.update_many(
            {"_id": {"$in": [d["_id"] for d in active]}},
            {"$set": {"revoked_at": utcnow(), "revoke_reason": "session_limit"}}, session=sess,
        )


def authenticate(access_token: str) -> AuthContext:
    if not access_token or not access_token.startswith("at_") or len(access_token) > 200:
        raise Unauthenticated()
    db = get_db()
    now = utcnow()
    sess = db.sessions.find_one({"access_hash": hash_token(access_token)})
    if (not sess or sess.get("revoked_at") is not None or sess["access_expires_at"] <= now
            or sess["absolute_expires_at"] <= now):
        raise Unauthenticated("Your session has expired. Please sign in again.", code="session_expired")
    user = db.users.find_one({"_id": sess["user_id"]})
    if not user or user["status"] != "active":
        raise Unauthenticated("Your session has expired. Please sign in again.", code="session_expired")
    if now - sess.get("last_seen_at", now) > LAST_SEEN_WRITE_INTERVAL:
        db.sessions.update_one({"_id": sess["_id"]}, {"$set": {"last_seen_at": now}})
    return AuthContext(user=user, session=sess)


def refresh(refresh_token: str, ip: str | None) -> IssuedTokens:
    s = get_settings()
    _ip_limit(ip)
    if not refresh_token or not refresh_token.startswith("rt_") or len(refresh_token) > 200:
        raise Unauthenticated("Your session has expired. Please sign in again.", code="session_expired")
    db = get_db()
    now = utcnow()
    presented = hash_token(refresh_token)
    new_access, new_refresh = "at_" + generate_token(), "rt_" + generate_token()
    access_exp = now + timedelta(seconds=s.access_token_ttl_seconds)

    # Atomic compare-and-swap: only one concurrent refresh can win the rotation.
    current = db.sessions.find_one({"refresh_hash": presented, "revoked_at": None})
    if current and current["refresh_expires_at"] > now and current["absolute_expires_at"] > now:
        refresh_exp = min(now + timedelta(days=s.refresh_token_ttl_days), current["absolute_expires_at"])
        updated = db.sessions.find_one_and_update(
            {"_id": current["_id"], "refresh_hash": presented, "revoked_at": None},
            {"$set": {
                "access_hash": hash_token(new_access), "access_expires_at": access_exp,
                "refresh_hash": hash_token(new_refresh), "refresh_expires_at": refresh_exp,
                "prev_refresh_hash": presented, "refresh_rotated_at": now, "last_seen_at": now,
            }},
            return_document=ReturnDocument.AFTER,
        )
        if updated:
            user = db.users.find_one({"_id": updated["user_id"]}, {"status": 1})
            if not user or user["status"] != "active":
                _revoke(updated["_id"], "account_inactive")
                raise Unauthenticated("Your session has expired. Please sign in again.", code="session_expired")
            log_event("auth.session_refreshed", user_id=updated["user_id"], session_id=updated["_id"])
            return IssuedTokens(updated["_id"], new_access, access_exp, new_refresh, refresh_exp)

    # Not the current token. Was it a previously rotated one?
    old = db.sessions.find_one({"prev_refresh_hash": presented})
    if old and old.get("revoked_at") is None:
        rotated_at = old.get("refresh_rotated_at")
        if rotated_at and now - rotated_at <= timedelta(seconds=s.refresh_reuse_grace_seconds):
            # Benign race (two requests refreshed at once). Do not revoke; the client should use the
            # tokens returned to the winning request.
            raise Unauthenticated("Session was refreshed by another request.", code="refresh_superseded")
        _revoke(old["_id"], "refresh_token_reuse")
        audit.record("auth.refresh_reuse_detected", user_id=old["user_id"], ip=ip, session_id=old["_id"])
    raise Unauthenticated("Your session has expired. Please sign in again.", code="session_expired")


def _revoke(session_id: str, reason: str, sess: ClientSession | None = None) -> bool:
    res = get_db().sessions.update_one(
        {"_id": session_id, "revoked_at": None},
        {"$set": {"revoked_at": utcnow(), "revoke_reason": reason}}, session=sess,
    )
    return res.modified_count == 1


def logout(ctx: AuthContext, ip: str | None) -> None:
    _revoke(ctx.session_id, "logout")
    audit.record("auth.logout", user_id=ctx.user_id, ip=ip, session_id=ctx.session_id)


def list_sessions(ctx: AuthContext) -> list[dict[str, Any]]:
    now = utcnow()
    cur = get_db().sessions.find(
        {"user_id": ctx.user_id, "revoked_at": None, "refresh_expires_at": {"$gt": now}},
        {"access_hash": 0, "refresh_hash": 0, "prev_refresh_hash": 0},
    ).sort("last_seen_at", -1).limit(get_settings().max_active_sessions_per_user)
    return list(cur)


def revoke_session(ctx: AuthContext, session_id: str, ip: str | None) -> None:
    from app.core.errors import NotFound

    res = get_db().sessions.update_one(
        {"_id": session_id, "user_id": ctx.user_id, "revoked_at": None},  # ownership enforced in the filter
        {"$set": {"revoked_at": utcnow(), "revoke_reason": "user_revoked"}},
    )
    if res.modified_count != 1:
        raise NotFound("Session not found.")
    audit.record("auth.session_revoked", user_id=ctx.user_id, ip=ip, revoked_session_id=session_id)


def revoke_other_sessions(ctx: AuthContext, ip: str | None) -> int:
    res = get_db().sessions.update_many(
        {"user_id": ctx.user_id, "revoked_at": None, "_id": {"$ne": ctx.session_id}},
        {"$set": {"revoked_at": utcnow(), "revoke_reason": "user_revoked_all_others"}},
    )
    audit.record("auth.other_sessions_revoked", user_id=ctx.user_id, ip=ip, count=res.modified_count)
    return res.modified_count


# ---------------------------------------------------------------- re-authentication & passwords

def reauthenticate(ctx: AuthContext, password: str, ip: str | None) -> datetime:
    s = get_settings()
    ratelimit.check("reauth_fail", ctx.user_id, limit=s.login_max_failures_per_identity,
                    window_seconds=s.login_failure_window_seconds)
    if not verify_password(ctx.user["password_hash"], password):
        ratelimit.hit("reauth_fail", ctx.user_id, limit=10**9, window_seconds=s.login_failure_window_seconds)
        audit.record("auth.reauth_failed", user_id=ctx.user_id, ip=ip)
        raise Unauthenticated("Password is incorrect.", code="invalid_credentials")
    now = utcnow()
    get_db().sessions.update_one({"_id": ctx.session_id}, {"$set": {"reauthenticated_at": now}})
    ctx.session["reauthenticated_at"] = now
    audit.record("auth.reauthenticated", user_id=ctx.user_id, ip=ip)
    return now


def require_recent_auth(ctx: AuthContext) -> None:
    at = ctx.session.get("reauthenticated_at")
    if not at or utcnow() - at > timedelta(seconds=get_settings().reauth_window_seconds):
        raise ReauthRequired()


def change_password(ctx: AuthContext, current_password: str, new_password: str, ip: str | None) -> None:
    if not verify_password(ctx.user["password_hash"], current_password):
        audit.record("auth.password_change_failed", user_id=ctx.user_id, ip=ip)
        raise Unauthenticated("Current password is incorrect.", code="invalid_credentials")
    _check_password_policy(new_password, ctx.user["email_normalized"], ctx.user["profile"].get("display_name"))
    if verify_password(ctx.user["password_hash"], new_password):
        raise ValidationFailed("New password must be different.", details={"new_password": ["Must differ."]})
    new_hash = hash_password(new_password)

    def txn(s: ClientSession) -> None:
        now = utcnow()
        get_db().users.update_one({"_id": ctx.user_id}, {
            "$set": {"password_hash": new_hash, "password_changed_at": now, "updated_at": now},
            "$inc": {"version": 1}}, session=s)
        get_db().sessions.update_many(
            {"user_id": ctx.user_id, "revoked_at": None, "_id": {"$ne": ctx.session_id}},
            {"$set": {"revoked_at": now, "revoke_reason": "password_changed"}}, session=s)
        get_db().one_time_tokens.update_many(
            {"user_id": ctx.user_id, "purpose": "reset_password", "used_at": None},
            {"$set": {"used_at": now, "invalidated": True}}, session=s)
        audit.record("auth.password_changed", user_id=ctx.user_id, session=s, ip=ip)

    run_in_transaction(txn)
    _security_notice(ctx.user["email"], "Your password was changed",
                     "Your password was just changed and your other devices were signed out. If this "
                     "wasn't you, reset your password immediately.")


def forgot_password(email: str, ip: str | None) -> str:
    _ip_limit(ip)
    if not get_settings().email_enabled:
        raise ServiceUnavailable("Password reset by email is not available.", code="email_disabled")
    email_norm = normalize_email(email)
    try:
        ratelimit.hit("forgot_pw", email_norm, limit=3, window_seconds=3600)
    except AppError:
        return GENERIC_RESET_MESSAGE
    user = get_db().users.find_one({"email_normalized": email_norm, "status": "active"})
    if user:
        token = _issue_one_time_token(user["_id"], "reset_password",
                                      timedelta(minutes=get_settings().password_reset_ttl_minutes))
        send_email(OutgoingEmail(
            to=user["email"], kind="password_reset", subject="Reset your password",
            text=f"Reset your password by opening this link in the app:\n\n{_link('reset-password', token)}\n\n"
                 f"Or paste this code in the app: {token}\n\nThe link expires in "
                 f"{get_settings().password_reset_ttl_minutes} minutes. If you didn't ask for this, ignore it.",
        ))
        audit.record("auth.password_reset_requested", user_id=user["_id"], ip=ip)
    else:
        dummy_password_hash()  # keep timing similar
    return GENERIC_RESET_MESSAGE


def reset_password(token: str, new_password: str, ip: str | None) -> None:
    _ip_limit(ip)
    db = get_db()
    # Validate policy before consuming the token so a weak password doesn't burn the link.
    probe = db.one_time_tokens.find_one({"token_hash": hash_token(token) if isinstance(token, str) else "",
                                         "purpose": "reset_password", "used_at": None,
                                         "expires_at": {"$gt": utcnow()}})
    if not probe:
        raise AppError("This link is invalid or has expired.", code="invalid_token")
    user = db.users.find_one({"_id": probe["user_id"]})
    if not user:
        raise AppError("This link is invalid or has expired.", code="invalid_token")
    _check_password_policy(new_password, user["email_normalized"], user["profile"].get("display_name"))
    new_hash = hash_password(new_password)

    def txn(s: ClientSession) -> None:
        doc = _consume_one_time_token(token, "reset_password", s)
        now = utcnow()
        db.users.update_one({"_id": doc["user_id"]}, {
            "$set": {"password_hash": new_hash, "password_changed_at": now, "updated_at": now},
            "$inc": {"version": 1}}, session=s)
        # All sessions end; any other outstanding reset tokens are invalidated.
        db.sessions.update_many({"user_id": doc["user_id"], "revoked_at": None},
                                {"$set": {"revoked_at": now, "revoke_reason": "password_reset"}}, session=s)
        db.one_time_tokens.update_many(
            {"user_id": doc["user_id"], "purpose": "reset_password", "used_at": None},
            {"$set": {"used_at": now, "invalidated": True}}, session=s)
        # Completing a reset proves mailbox control, so it also verifies the email.
        db.users.update_one({"_id": doc["user_id"], "email_verified_at": None},
                            {"$set": {"email_verified_at": now}}, session=s)
        audit.record("auth.password_reset_completed", user_id=doc["user_id"], session=s, ip=ip)

    run_in_transaction(txn)
    _security_notice(user["email"], "Your password was reset",
                     "Your password was reset and all devices were signed out. If this wasn't you, contact support.")


def _security_notice(to: str, subject: str, text: str) -> None:
    try:
        send_email(OutgoingEmail(to=to, kind="security_notice", subject=subject, text=text))
    except Exception:  # noqa: BLE001 - a notice failure must not undo a completed security action
        log_event("email.security_notice_failed", level=logging.WARNING)
