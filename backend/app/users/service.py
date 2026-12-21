"""Profile, preferences, data export and account deletion."""

from __future__ import annotations

import hashlib
import json
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any

from pymongo import ReturnDocument
from pymongo.client_session import ClientSession

from app.auth.service import AuthContext, _consume_one_time_token, _issue_one_time_token, require_recent_auth
from app.config import get_settings
from app.core import audit, lifecycle, ratelimit
from app.core.errors import AppError, NotFound, Unauthenticated, ValidationFailed
from app.core.logging import log_event
from app.core.security import verify_password
from app.core.util import utcnow
from app.db import get_db, run_in_transaction

DELETION_CONFIRM_PHRASE = "DELETE MY ACCOUNT"
EXPORT_FORMAT_VERSION = 1


# ---------------------------------------------------------------- profile & preferences

def update_profile(ctx: AuthContext, changes: dict[str, Any], ip: str | None) -> dict[str, Any]:
    if not changes:
        return ctx.user
    now = utcnow()
    sets: dict[str, Any] = {"updated_at": now}
    for key in ("display_name", "full_name"):
        if key in changes:
            sets[f"profile.{key}"] = changes[key]
    if changes.get("onboarding_completed") is True and not ctx.user["profile"].get("onboarding_completed_at"):
        sets["profile.onboarding_completed_at"] = now
    user = get_db().users.find_one_and_update(
        {"_id": ctx.user_id, "status": "active"}, {"$set": sets, "$inc": {"version": 1}},
        return_document=ReturnDocument.AFTER,
    )
    if not user:
        raise NotFound()
    audit.record("user.profile_updated", user_id=ctx.user_id, ip=ip, fields=sorted(changes))
    return user


def update_preferences(ctx: AuthContext, changes: dict[str, Any], ip: str | None) -> dict[str, Any]:
    if not changes:
        return ctx.user
    sets: dict[str, Any] = {"updated_at": utcnow()}
    for key, value in changes.items():
        if isinstance(value, dict):  # nested groups are merged field-by-field
            for sub, subval in value.items():
                sets[f"preferences.{key}.{sub}"] = subval
        else:
            sets[f"preferences.{key}"] = value
    user = get_db().users.find_one_and_update(
        {"_id": ctx.user_id, "status": "active"}, {"$set": sets, "$inc": {"version": 1}},
        return_document=ReturnDocument.AFTER,
    )
    if not user:
        raise NotFound()
    audit.record("user.preferences_updated", user_id=ctx.user_id, ip=ip,
                 fields=sorted(k.removeprefix("preferences.") for k in sets if k != "updated_at"))
    return user


# ---------------------------------------------------------------- data export

def _jsonable(value: Any) -> Any:
    if isinstance(value, datetime):
        return value.isoformat()
    if isinstance(value, dict):
        return {k: _jsonable(v) for k, v in value.items() if k not in _NEVER_EXPORT}
    if isinstance(value, list):
        return [_jsonable(v) for v in value]
    return value


# Secrets that must never appear in an export even though they live on exported documents.
_NEVER_EXPORT = {"password_hash", "access_hash", "refresh_hash", "prev_refresh_hash", "token_hash",
                 "idempotency_fingerprint"}


def export_stream(ctx: AuthContext, ip: str | None) -> Iterator[bytes]:
    """Stream the user's data as one JSON document, section by section (bounded memory)."""
    require_recent_auth(ctx)
    ratelimit.hit("export", ctx.user_id, limit=5, window_seconds=3600)
    audit.record("privacy.data_exported", user_id=ctx.user_id, ip=ip)
    user_id = ctx.user_id

    def gen() -> Iterator[bytes]:
        header = {"format_version": EXPORT_FORMAT_VERSION, "generated_at": utcnow().isoformat(), "user_id": user_id}
        yield (json.dumps(header)[:-1] + ',"sections":{').encode()
        first_section = True
        for participant in lifecycle.participants():
            for name, rows in participant.exporter(user_id):
                yield (("" if first_section else ",") + json.dumps(name) + ":[").encode()
                first_section = False
                first_row = True
                for row in rows:
                    yield (("" if first_row else ",") + json.dumps(_jsonable(row), default=str)).encode()
                    first_row = False
                yield b"]"
        yield b"}}"

    return gen()


def _identity_exporter(user_id: str):  # noqa: ANN202
    db = get_db()
    user = db.users.find_one({"_id": user_id})
    yield "user", [user] if user else []
    yield "sessions", db.sessions.find({"user_id": user_id}).sort("created_at", -1).limit(1000)
    yield "security_events", db.audit_events.find({"user_id": user_id}).sort("created_at", 1)


def _identity_deleter(user_id: str) -> dict[str, int]:
    db = get_db()
    return {
        "sessions": db.sessions.delete_many({"user_id": user_id}).deleted_count,
        "one_time_tokens": db.one_time_tokens.delete_many({"user_id": user_id}).deleted_count,
        "audit_events": db.audit_events.delete_many({"user_id": user_id}).deleted_count,
    }


lifecycle.register("identity", exporter=_identity_exporter, deleter=_identity_deleter, order=1000)


# ---------------------------------------------------------------- account deletion

def request_deletion(ctx: AuthContext, password: str, ip: str | None) -> tuple[str, datetime]:
    """Step 1: re-verify the password and issue a short-lived confirmation token."""
    s = get_settings()
    ratelimit.check("reauth_fail", ctx.user_id, limit=s.login_max_failures_per_identity,
                    window_seconds=s.login_failure_window_seconds)
    if not verify_password(ctx.user["password_hash"], password):
        ratelimit.hit("reauth_fail", ctx.user_id, limit=10**9, window_seconds=s.login_failure_window_seconds)
        audit.record("privacy.deletion_request_failed", user_id=ctx.user_id, ip=ip)
        raise Unauthenticated("Password is incorrect.", code="invalid_credentials")
    ttl = timedelta(minutes=s.deletion_confirm_ttl_minutes)
    token = _issue_one_time_token(ctx.user_id, "confirm_deletion", ttl)
    audit.record("privacy.deletion_requested", user_id=ctx.user_id, ip=ip)
    return token, utcnow() + ttl


def confirm_deletion(ctx: AuthContext, token: str, phrase: str, ip: str | None) -> dict[str, Any]:
    """Step 2: explicit confirmation phrase + token -> irreversible deletion of all user data."""
    if phrase != DELETION_CONFIRM_PHRASE:
        raise ValidationFailed("Type the confirmation phrase exactly.",
                               details={"confirm_phrase": [f"Must be '{DELETION_CONFIRM_PHRASE}'."]})
    user_id = ctx.user_id

    def phase1(s: ClientSession) -> None:
        doc = _consume_one_time_token(token, "confirm_deletion", s)
        if doc["user_id"] != user_id:  # a token minted for another account can never delete this one
            raise AppError("This link is invalid or has expired.", code="invalid_token")
        now = utcnow()
        res = get_db().users.update_one({"_id": user_id, "status": "active"},
                                        {"$set": {"status": "pending_deletion", "deletion_started_at": now,
                                                  "updated_at": now}}, session=s)
        if res.modified_count != 1:
            raise NotFound()
        get_db().sessions.update_many({"user_id": user_id, "revoked_at": None},
                                      {"$set": {"revoked_at": now, "revoke_reason": "account_deleted"}}, session=s)

    run_in_transaction(phase1)
    receipt = complete_deletion(user_id)
    return receipt


def complete_deletion(user_id: str) -> dict[str, Any]:
    """Phase 2 (idempotent): run all module deleters, then remove the user document."""
    counts: dict[str, int] = {}
    for participant in lifecycle.participants():
        for coll, n in participant.deleter(user_id).items():
            counts[f"{participant.name}.{coll}"] = n
    get_db().users.delete_one({"_id": user_id, "status": "pending_deletion"})
    # Keep a non-identifying tombstone so operators can prove a deletion happened.
    ref = hashlib.sha256(user_id.encode()).hexdigest()[:16]
    audit.record("privacy.account_deleted", user_id=None, deleted_user_ref=ref, counts=counts)
    log_event("privacy.account_deleted", deleted_user_ref=ref)
    return {"deleted_user_ref": ref, "deleted_records": counts, "completed_at": utcnow().isoformat()}


def resume_pending_deletions() -> int:
    n = 0
    for u in get_db().users.find({"status": "pending_deletion"}, {"_id": 1}).limit(1000):
        complete_deletion(u["_id"])
        n += 1
    return n
