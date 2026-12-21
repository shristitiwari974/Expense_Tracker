"""Recurring transaction rules.

A rule is CONFIGURATION, not a ledger entry: it never affects totals. A ledger entry exists only
after `post_occurrence` has committed it. Posting is idempotent twice over:
  * unique index (recurring_id, occurrence_date) on transactions, and
  * a deterministic Idempotency-Key "recurring:<rule>:<date>".
Who triggers posting:
  * the user, from the app ("Record now" on a due occurrence) - POST /recurring/{id}/record;
  * an operator/scheduler via `python -m app.cli post-due-recurring` - the scheduler integration
    boundary. NO scheduler is wired up yet; nothing posts automatically until one is deployed.
Occurrence dates are local calendar dates in the user's timezone; a posted entry is timestamped at
12:00 local time on that date.
"""

from __future__ import annotations

import calendar
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.auth.service import AuthContext
from app.core import audit as security_audit
from app.core.errors import AppError, Conflict, NotFound, PreconditionFailed, ValidationFailed
from app.core.logging import log_event
from app.core.util import new_id, utcnow
from app.db import get_db
from app.ledger import transactions

MAX_RULES = 200
TEMPLATE_FIELDS = ("type", "amount_minor", "currency", "title", "category_id", "merchant", "account_id",
                   "payment_method_id", "notes", "tags")


def add_months(d: date, months: int, anchor_day: int) -> date:
    m = d.month - 1 + months
    y = d.year + m // 12
    m = m % 12 + 1
    return date(y, m, min(anchor_day, calendar.monthrange(y, m)[1]))


def next_after(current: date, rule: dict[str, Any]) -> date:
    n = rule["interval"]
    anchor = date.fromisoformat(rule["start_date"]).day
    match rule["frequency"]:
        case "daily":
            return current + timedelta(days=n)
        case "weekly":
            return current + timedelta(weeks=n)
        case "monthly":
            return add_months(current, n, anchor)
        case "yearly":
            return add_months(current, 12 * n, anchor)
    raise ValueError("unknown frequency")


def _within_end(d: date | None, rule: dict[str, Any]) -> date | None:
    if d is None:
        return None
    if rule.get("end_date") and d > date.fromisoformat(rule["end_date"]):
        return None
    return d


def get_owned(user_id: str, rule_id: str) -> dict[str, Any]:
    doc = get_db().recurring_rules.find_one({"_id": rule_id, "user_id": user_id})
    if not doc:
        raise NotFound("Recurring transaction not found.")
    return doc


def _validate_template(user_id: str, rule: dict[str, Any], old: dict[str, Any] | None) -> None:
    if rule.get("end_date") and rule["end_date"] < rule["start_date"]:
        raise ValidationFailed(details={"end_date": ["Must be on or after the start date."]})
    transactions._validate(user_id, {**rule, "counter_account_id": None, "refund_of_id": None}, old, None)


def list_rules(user_id: str) -> list[dict[str, Any]]:
    return list(get_db().recurring_rules.find({"user_id": user_id})
                .sort([("is_active", -1), ("next_occurrence_date", 1)]).limit(MAX_RULES))


def create(ctx: AuthContext, data: dict[str, Any], idempotency_key: str, fp: str, ip: str | None
           ) -> tuple[dict[str, Any], bool]:
    db = get_db()
    prior = db.recurring_rules.find_one({"user_id": ctx.user_id, "idempotency_key": idempotency_key})
    if prior:
        if prior.get("idempotency_fingerprint") != fp:
            raise Conflict("This Idempotency-Key was already used for a different request.",
                           code="idempotency_key_reused")
        return prior, True
    if db.recurring_rules.count_documents({"user_id": ctx.user_id}) >= MAX_RULES:
        raise Conflict(f"You can have at most {MAX_RULES} recurring transactions.", code="limit_reached")
    now = utcnow()
    doc = {"_id": new_id(), "user_id": ctx.user_id, **{f: data.get(f) for f in TEMPLATE_FIELDS},
           "tags": data.get("tags") or [], "frequency": data["frequency"], "interval": data.get("interval", 1),
           "start_date": data["start_date"], "end_date": data.get("end_date"),
           "next_occurrence_date": data["start_date"], "last_posted_date": None, "is_active": True,
           "idempotency_key": idempotency_key, "idempotency_fingerprint": fp,
           "created_at": now, "updated_at": now, "version": 1}
    _validate_template(ctx.user_id, doc, None)
    try:
        db.recurring_rules.insert_one(doc)
    except DuplicateKeyError:
        return create(ctx, data, idempotency_key, fp, ip)
    security_audit.record("recurring.created", user_id=ctx.user_id, ip=ip, recurring_id=doc["_id"])
    return doc, False


def update(ctx: AuthContext, rule_id: str, patch: dict[str, Any], expected_version: int, ip: str | None
           ) -> dict[str, Any]:
    old = get_owned(ctx.user_id, rule_id)
    if old["version"] != expected_version:
        raise PreconditionFailed(details={"current_version": old["version"]})
    new = {**old, **patch}
    _validate_template(ctx.user_id, new, old)
    sets = {**patch, "updated_at": utcnow()}
    schedule_changed = any(k in patch for k in ("frequency", "interval", "start_date", "end_date"))
    if schedule_changed:
        # Recompute the next occurrence: first scheduled date after the last posted one.
        d = date.fromisoformat(new["start_date"])
        last = date.fromisoformat(old["last_posted_date"]) if old.get("last_posted_date") else None
        guard = 0
        while last and d <= last and guard < 100_000:
            d = next_after(d, new)
            guard += 1
        nxt = _within_end(d, new)
        sets["next_occurrence_date"] = nxt.isoformat() if nxt else None
        if nxt is None:
            sets["is_active"] = False
    doc = get_db().recurring_rules.find_one_and_update(
        {"_id": rule_id, "user_id": ctx.user_id, "version": expected_version},
        {"$set": sets, "$inc": {"version": 1}}, return_document=ReturnDocument.AFTER)
    if not doc:
        raise PreconditionFailed()
    security_audit.record("recurring.updated", user_id=ctx.user_id, ip=ip, recurring_id=rule_id, fields=sorted(patch))
    return doc


def set_active(ctx: AuthContext, rule_id: str, active: bool, ip: str | None) -> dict[str, Any]:
    old = get_owned(ctx.user_id, rule_id)
    if active and not old.get("next_occurrence_date"):
        raise Conflict("This schedule has ended. Change its end date to reactivate it.", code="schedule_ended")
    doc = get_db().recurring_rules.find_one_and_update(
        {"_id": rule_id, "user_id": ctx.user_id},
        {"$set": {"is_active": active, "updated_at": utcnow()}, "$inc": {"version": 1}},
        return_document=ReturnDocument.AFTER)
    security_audit.record("recurring.activated" if active else "recurring.deactivated", user_id=ctx.user_id,
                          ip=ip, recurring_id=rule_id)
    return doc  # type: ignore[return-value]


def _user_today(user_id: str) -> tuple[date, str]:
    user = get_db().users.find_one({"_id": user_id}, {"preferences.timezone": 1})
    tz = (user or {}).get("preferences", {}).get("timezone", "UTC")
    return datetime.now(ZoneInfo(tz)).date(), tz


def _advance(rule: dict[str, Any], posted: date, skipped: bool) -> dict[str, Any]:
    nxt = _within_end(next_after(posted, rule), rule)
    sets: dict[str, Any] = {"next_occurrence_date": nxt.isoformat() if nxt else None, "updated_at": utcnow()}
    if not skipped:
        sets["last_posted_date"] = posted.isoformat()
    if nxt is None:
        sets["is_active"] = False
    doc = get_db().recurring_rules.find_one_and_update(
        {"_id": rule["_id"], "next_occurrence_date": posted.isoformat()},  # idempotent advance
        {"$set": sets, "$inc": {"version": 1}}, return_document=ReturnDocument.AFTER)
    return doc or get_db().recurring_rules.find_one({"_id": rule["_id"]})  # type: ignore[return-value]


def post_occurrence(user_id: str, rule_id: str, actor: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    """Commit the rule's next DUE occurrence to the ledger. Returns (transaction, updated_rule)."""
    rule = get_db().recurring_rules.find_one({"_id": rule_id, "user_id": user_id})
    if not rule:
        raise NotFound("Recurring transaction not found.")
    if not rule["is_active"] or not rule.get("next_occurrence_date"):
        raise Conflict("This recurring transaction is not active.", code="recurring_inactive")
    occ = date.fromisoformat(rule["next_occurrence_date"])
    today, tz = _user_today(user_id)
    if occ > today:
        raise Conflict(f"The next occurrence is on {occ.isoformat()} and isn't due yet.", code="not_due")
    occurred_at = datetime.combine(occ, time(12, 0), tzinfo=ZoneInfo(tz)).astimezone(UTC)
    data = {**{f: rule.get(f) for f in TEMPLATE_FIELDS}, "occurred_at": occurred_at, "status": "completed"}
    key = f"recurring:{rule_id}:{occ.isoformat()}"
    fp = transactions.fingerprint({"rule": rule_id, "date": occ.isoformat()})
    try:
        doc, replayed = transactions.create(
            user_id, data, idempotency_key=key, actor=actor, fp=fp,
            server_fields={"source": "recurring", "recurring_id": rule_id, "occurrence_date": occ.isoformat()})
    except DuplicateKeyError:
        doc = get_db().transactions.find_one({"recurring_id": rule_id, "occurrence_date": occ.isoformat()})
        replayed = True
    updated_rule = _advance(rule, occ, skipped=False)
    log_event("recurring.occurrence_posted", user_id=user_id, recurring_id=rule_id, occurrence=occ.isoformat(),
              replayed=replayed)
    return doc, updated_rule  # type: ignore[return-value]


def skip_next(ctx: AuthContext, rule_id: str, ip: str | None) -> dict[str, Any]:
    rule = get_owned(ctx.user_id, rule_id)
    if not rule["is_active"] or not rule.get("next_occurrence_date"):
        raise Conflict("This recurring transaction is not active.", code="recurring_inactive")
    occ = date.fromisoformat(rule["next_occurrence_date"])
    doc = _advance(rule, occ, skipped=True)
    security_audit.record("recurring.occurrence_skipped", user_id=ctx.user_id, ip=ip, recurring_id=rule_id,
                          occurrence=occ.isoformat())
    return doc


def post_all_due(limit: int = 1000) -> dict[str, int]:
    """Scheduler boundary: post every due occurrence (catching up missed ones), idempotently."""
    posted = failed = 0
    today_utc = datetime.now(UTC).date() + timedelta(days=1)  # coarse prefilter; exact check is per user tz
    for rule in get_db().recurring_rules.find(
            {"is_active": True, "next_occurrence_date": {"$lte": today_utc.isoformat()}}).limit(limit):
        for _ in range(366):  # catch up, bounded
            try:
                _, rule = post_occurrence(rule["user_id"], rule["_id"], {"type": "recurring", "id": rule["_id"]})
                posted += 1
                if not rule.get("is_active"):
                    break
            except AppError as exc:
                if exc.code != "not_due":
                    failed += 1
                    log_event("recurring.post_failed", recurring_id=rule["_id"], code=exc.code)
                break
    return {"posted": posted, "failed": failed}
