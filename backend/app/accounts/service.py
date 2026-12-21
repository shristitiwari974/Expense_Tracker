"""Personal tracking accounts (labels/configuration only - no bank connectivity or balances)."""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from pymongo import ReturnDocument
from pymongo.client_session import ClientSession
from pymongo.errors import DuplicateKeyError

from app.auth.service import AuthContext
from app.core import audit, lifecycle
from app.core.errors import Conflict, NotFound, PreconditionFailed, ValidationFailed
from app.core.util import name_key, new_id, utcnow
from app.db import get_db, run_in_transaction

MAX_ACCOUNTS_PER_USER = 100

# Later modules register "is this account referenced?" checks (e.g. the ledger), so Module 1 can
# protect invariants such as an account's currency without importing those modules.
UsageChecker = Callable[[str, str], bool]
_usage_checkers: list[UsageChecker] = []


def register_usage_checker(fn: UsageChecker) -> None:
    _usage_checkers.append(fn)


def is_account_in_use(user_id: str, account_id: str) -> bool:
    return any(fn(user_id, account_id) for fn in _usage_checkers)


def get_owned(user_id: str, account_id: str, session: ClientSession | None = None) -> dict[str, Any]:
    """Fetch an account only if it belongs to `user_id`; otherwise 404 (no existence oracle)."""
    doc = get_db().financial_accounts.find_one({"_id": account_id, "user_id": user_id}, session=session)
    if not doc:
        raise NotFound("Account not found.")
    return doc


def list_accounts(user_id: str, include_inactive: bool) -> list[dict[str, Any]]:
    q: dict[str, Any] = {"user_id": user_id}
    if not include_inactive:
        q["is_active"] = True
    return list(get_db().financial_accounts.find(q).sort([("is_active", -1), ("sort_order", 1), ("created_at", 1)])
                .limit(MAX_ACCOUNTS_PER_USER))


def create(ctx: AuthContext, data: dict[str, Any], ip: str | None) -> dict[str, Any]:
    db = get_db()
    now = utcnow()
    currency = data.get("currency") or ctx.user["preferences"]["currency"]
    _check_custom(data)
    doc = {
        "_id": new_id(), "user_id": ctx.user_id, "name": data["name"], "name_key": name_key(data["name"]),
        "type": data["type"], "custom_type_label": data.get("custom_type_label"), "currency": currency,
        "institution_name": data.get("institution_name"), "last4": data.get("last4"),
        "color": data.get("color"), "icon": data.get("icon"), "notes": data.get("notes"),
        "sort_order": data.get("sort_order", 0), "is_active": True, "is_default": False,
        "created_at": now, "updated_at": now, "version": 1,
    }
    make_default = bool(data.get("is_default"))

    def txn(s: ClientSession) -> dict[str, Any]:
        count = db.financial_accounts.count_documents({"user_id": ctx.user_id}, session=s)
        if count >= MAX_ACCOUNTS_PER_USER:
            raise Conflict(f"You can have at most {MAX_ACCOUNTS_PER_USER} accounts.", code="limit_reached")
        has_default = db.financial_accounts.count_documents({"user_id": ctx.user_id, "is_default": True},
                                                            session=s) > 0
        if make_default or not has_default:  # the first account becomes the default automatically
            db.financial_accounts.update_many({"user_id": ctx.user_id, "is_default": True},
                                              {"$set": {"is_default": False, "updated_at": now}}, session=s)
            doc["is_default"] = True
        db.financial_accounts.insert_one(doc, session=s)
        audit.record("account.created", user_id=ctx.user_id, session=s, ip=ip, account_id=doc["_id"],
                     type=doc["type"])
        return doc

    try:
        return run_in_transaction(txn)
    except DuplicateKeyError as exc:
        raise Conflict("You already have an account with this name.", code="duplicate_name") from exc


def _check_custom(data: dict[str, Any], existing: dict[str, Any] | None = None) -> None:
    acc_type = data.get("type", existing["type"] if existing else None)
    label = data["custom_type_label"] if "custom_type_label" in data else (existing or {}).get("custom_type_label")
    if acc_type == "custom" and not label:
        raise ValidationFailed(details={"custom_type_label": ["Required for custom accounts."]})
    if acc_type != "custom" and "custom_type_label" in data and data["custom_type_label"]:
        raise ValidationFailed(details={"custom_type_label": ["Only allowed for custom accounts."]})


def update(ctx: AuthContext, account_id: str, data: dict[str, Any], ip: str | None) -> dict[str, Any]:
    db = get_db()
    existing = get_owned(ctx.user_id, account_id)
    expected_version = data.pop("version", None)
    _check_custom(data, existing)
    if "currency" in data and data["currency"] != existing["currency"] and is_account_in_use(ctx.user_id, account_id):
        raise Conflict("The currency of an account that already has transactions can't be changed.",
                       code="account_in_use")
    if data.get("type") and data["type"] != "custom":
        data["custom_type_label"] = None
    make_default = data.pop("is_default", None)
    now = utcnow()
    sets: dict[str, Any] = {**data, "updated_at": now}
    if "name" in data:
        sets["name_key"] = name_key(data["name"])

    def txn(s: ClientSession) -> dict[str, Any]:
        q: dict[str, Any] = {"_id": account_id, "user_id": ctx.user_id}
        if expected_version is not None:
            q["version"] = expected_version
        if make_default:
            if not existing["is_active"]:
                raise Conflict("An inactive account can't be the default.", code="account_inactive")
            db.financial_accounts.update_many({"user_id": ctx.user_id, "is_default": True, "_id": {"$ne": account_id}},
                                              {"$set": {"is_default": False, "updated_at": now}}, session=s)
            sets["is_default"] = True
        elif make_default is False:
            sets["is_default"] = False
        doc = db.financial_accounts.find_one_and_update(q, {"$set": sets, "$inc": {"version": 1}}, session=s,
                                                        return_document=ReturnDocument.AFTER)
        if not doc:
            raise PreconditionFailed()
        audit.record("account.updated", user_id=ctx.user_id, session=s, ip=ip, account_id=account_id,
                     fields=sorted(k for k in sets if k not in ("updated_at", "name_key")))
        return doc

    try:
        return run_in_transaction(txn)
    except DuplicateKeyError as exc:
        raise Conflict("You already have an account with this name.", code="duplicate_name") from exc


def set_active(ctx: AuthContext, account_id: str, active: bool, ip: str | None) -> dict[str, Any]:
    get_owned(ctx.user_id, account_id)
    now = utcnow()
    sets: dict[str, Any] = {"is_active": active, "updated_at": now}
    if not active:
        sets["is_default"] = False  # a deactivated account can no longer be the default
    doc = get_db().financial_accounts.find_one_and_update(
        {"_id": account_id, "user_id": ctx.user_id}, {"$set": sets, "$inc": {"version": 1}},
        return_document=ReturnDocument.AFTER)
    if not doc:
        raise NotFound("Account not found.")
    audit.record("account.reactivated" if active else "account.deactivated", user_id=ctx.user_id, ip=ip,
                 account_id=account_id)
    return doc


def require_usable(user_id: str, account_id: str, session: ClientSession | None = None) -> dict[str, Any]:
    """For new financial entries: account must be owned AND active."""
    doc = get_owned(user_id, account_id, session)
    if not doc["is_active"]:
        raise Conflict("This account is deactivated. Reactivate it to use it.", code="account_inactive")
    return doc


def _exporter(user_id: str):  # noqa: ANN202
    yield "financial_accounts", get_db().financial_accounts.find({"user_id": user_id}).sort("created_at", 1)


def _deleter(user_id: str) -> dict[str, int]:
    return {"financial_accounts": get_db().financial_accounts.delete_many({"user_id": user_id}).deleted_count}


lifecycle.register("accounts", exporter=_exporter, deleter=_deleter, order=900)
