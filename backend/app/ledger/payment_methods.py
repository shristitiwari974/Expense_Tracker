"""Payment methods: HOW money moved (UPI, card, cash...), distinct from the account it moved from/to."""

from __future__ import annotations

from typing import Any

from pymongo import ReturnDocument
from pymongo.client_session import ClientSession
from pymongo.errors import DuplicateKeyError

from app.accounts import service as accounts
from app.auth.service import AuthContext
from app.core import audit as security_audit
from app.core.errors import Conflict, NotFound, PreconditionFailed
from app.core.util import name_key, new_id, utcnow
from app.db import get_db

MAX_PAYMENT_METHODS = 50
KINDS = ("cash", "upi", "debit_card", "credit_card", "net_banking", "wallet", "cheque", "bank_transfer", "other")


def get_owned(user_id: str, pm_id: str, session: ClientSession | None = None) -> dict[str, Any]:
    doc = get_db().payment_methods.find_one({"_id": pm_id, "user_id": user_id}, session=session)
    if not doc:
        raise NotFound("Payment method not found.")
    return doc


def require_usable(user_id: str, pm_id: str, session: ClientSession | None = None) -> dict[str, Any]:
    doc = get_owned(user_id, pm_id, session)
    if not doc["is_active"]:
        raise Conflict("This payment method is deactivated.", code="payment_method_inactive")
    return doc


def list_methods(user_id: str, include_inactive: bool) -> list[dict[str, Any]]:
    q: dict[str, Any] = {"user_id": user_id}
    if not include_inactive:
        q["is_active"] = True
    return list(get_db().payment_methods.find(q).sort([("is_active", -1), ("name_key", 1)]).limit(MAX_PAYMENT_METHODS))


def create(ctx: AuthContext, data: dict[str, Any], ip: str | None) -> dict[str, Any]:
    if data.get("account_id"):
        accounts.get_owned(ctx.user_id, data["account_id"])
    if get_db().payment_methods.count_documents({"user_id": ctx.user_id}) >= MAX_PAYMENT_METHODS:
        raise Conflict(f"You can have at most {MAX_PAYMENT_METHODS} payment methods.", code="limit_reached")
    now = utcnow()
    doc = {"_id": new_id(), "user_id": ctx.user_id, "name": data["name"], "name_key": name_key(data["name"]),
           "kind": data["kind"], "account_id": data.get("account_id"), "is_active": True,
           "created_at": now, "updated_at": now, "version": 1}
    try:
        get_db().payment_methods.insert_one(doc)
    except DuplicateKeyError as exc:
        raise Conflict("You already have a payment method with this name.", code="duplicate_name") from exc
    security_audit.record("payment_method.created", user_id=ctx.user_id, ip=ip, payment_method_id=doc["_id"])
    return doc


def update(ctx: AuthContext, pm_id: str, data: dict[str, Any], ip: str | None) -> dict[str, Any]:
    get_owned(ctx.user_id, pm_id)
    if data.get("account_id"):
        accounts.get_owned(ctx.user_id, data["account_id"])
    expected_version = data.pop("version", None)
    sets: dict[str, Any] = {**data, "updated_at": utcnow()}
    if "name" in data:
        sets["name_key"] = name_key(data["name"])
    q: dict[str, Any] = {"_id": pm_id, "user_id": ctx.user_id}
    if expected_version is not None:
        q["version"] = expected_version
    try:
        doc = get_db().payment_methods.find_one_and_update(q, {"$set": sets, "$inc": {"version": 1}},
                                                           return_document=ReturnDocument.AFTER)
    except DuplicateKeyError as exc:
        raise Conflict("You already have a payment method with this name.", code="duplicate_name") from exc
    if not doc:
        raise PreconditionFailed()
    security_audit.record("payment_method.updated", user_id=ctx.user_id, ip=ip, payment_method_id=pm_id,
                          fields=sorted(data))
    return doc


def set_active(ctx: AuthContext, pm_id: str, active: bool, ip: str | None) -> dict[str, Any]:
    get_owned(ctx.user_id, pm_id)
    doc = get_db().payment_methods.find_one_and_update(
        {"_id": pm_id, "user_id": ctx.user_id},
        {"$set": {"is_active": active, "updated_at": utcnow()}, "$inc": {"version": 1}},
        return_document=ReturnDocument.AFTER)
    security_audit.record("payment_method.reactivated" if active else "payment_method.deactivated",
                          user_id=ctx.user_id, ip=ip, payment_method_id=pm_id)
    return doc  # type: ignore[return-value]
