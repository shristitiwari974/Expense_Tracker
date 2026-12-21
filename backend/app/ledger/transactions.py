"""The ledger service: the ONLY code path that writes ledger entries.

Representation
  * expense / income : one document; `account_id` = where money left/arrived (optional).
  * transfer         : ONE document; `account_id` = source, `counter_account_id` = destination.
                       Never counted as income or expense.
  * refund           : one document; optional `refund_of_id` -> original expense. The original's
                       `refunded_minor` is maintained transactionally (conditional $inc) so the sum
                       of live refunds can never exceed the original amount, even under concurrency
                       (also enforced by the collection validator).
Every write runs in a MongoDB transaction together with its audit row(s). Creates are idempotent
via a client-supplied Idempotency-Key (unique index per user). Updates/deletes use optimistic
concurrency: the caller must send the `version` it last saw.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from pymongo import ReturnDocument
from pymongo.client_session import ClientSession
from pymongo.errors import DuplicateKeyError

from app.accounts import service as accounts
from app.auth.service import AuthContext
from app.core.errors import Conflict, NotFound, PreconditionFailed, ValidationFailed
from app.core.logging import log_event
from app.core.money import from_minor
from app.core.util import name_key, new_id, utcnow
from app.db import get_db, run_in_transaction
from app.ledger import audit, categories, payment_methods

EDITABLE_FIELDS = ("type", "amount_minor", "currency", "title", "category_id", "merchant", "description",
                   "occurred_at", "payment_method_id", "account_id", "counter_account_id", "refund_of_id",
                   "notes", "tags", "attachment_ref", "status")


def user_actor(ctx: AuthContext) -> dict[str, Any]:
    return {"type": "user", "id": ctx.user_id, "session_id": ctx.session_id}


def fingerprint(payload: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(payload, sort_keys=True, default=str, separators=(",", ":")).encode()).hexdigest()


def _search_text(d: dict[str, Any]) -> str:
    parts = [d.get("title"), d.get("merchant"), d.get("description"), d.get("notes"), " ".join(d.get("tags") or [])]
    return " ".join(p for p in parts if p).casefold()[:2000]


def get_owned(user_id: str, txn_id: str, *, include_deleted: bool = False,
              session: ClientSession | None = None) -> dict[str, Any]:
    q: dict[str, Any] = {"_id": txn_id, "user_id": user_id}
    if not include_deleted:
        q["is_deleted"] = False
    doc = get_db().transactions.find_one(q, session=session)
    if not doc:
        raise NotFound("Transaction not found.")
    return doc


# ---------------------------------------------------------------- validation of references

def _validate(user_id: str, new: dict[str, Any], old: dict[str, Any] | None, s: ClientSession) -> None:
    t = new["type"]
    unchanged = (lambda f: old is not None and old.get(f) == new.get(f))  # noqa: E731

    if t == "transfer":
        if not new.get("account_id") or not new.get("counter_account_id"):
            raise ValidationFailed("A transfer needs a source and a destination account.",
                                   details={"account_id": ["Required."], "counter_account_id": ["Required."]})
        if new["account_id"] == new["counter_account_id"]:
            raise ValidationFailed("Source and destination accounts must be different.",
                                   details={"counter_account_id": ["Must differ from the source account."]})
        if new.get("category_id"):
            raise ValidationFailed(details={"category_id": ["Transfers don't have a category."]})
        if new.get("merchant"):
            raise ValidationFailed(details={"merchant": ["Transfers don't have a merchant."]})
        for field in ("account_id", "counter_account_id"):
            acc = (accounts.get_owned(user_id, new[field], s) if unchanged(field)
                   else accounts.require_usable(user_id, new[field], s))
            if acc["currency"] != new["currency"]:
                raise Conflict(
                    f"Account '{acc['name']}' uses {acc['currency']}; transfers must be in the accounts' "
                    "currency. Cross-currency transfers aren't supported.", code="currency_mismatch")
    else:
        if new.get("counter_account_id"):
            raise ValidationFailed(details={"counter_account_id": ["Only transfers have a destination account."]})
        if new.get("account_id"):
            if unchanged("account_id"):
                accounts.get_owned(user_id, new["account_id"], s)
            else:
                accounts.require_usable(user_id, new["account_id"], s)
        if new.get("category_id"):
            categories.require_assignable(user_id, new["category_id"], t, allow_archived=unchanged("category_id"),
                                          session=s)
    if t != "refund" and new.get("refund_of_id"):
        raise ValidationFailed(details={"refund_of_id": ["Only refunds can link to an original expense."]})
    if new.get("payment_method_id"):
        if unchanged("payment_method_id"):
            payment_methods.get_owned(user_id, new["payment_method_id"], s)
        else:
            payment_methods.require_usable(user_id, new["payment_method_id"], s)


def _adjust_refunded(user_id: str, original_id: str, delta: int, currency: str, refund_id: str,
                     event: str, actor: dict[str, Any], s: ClientSession) -> dict[str, Any]:
    """Atomically add `delta` to the original expense's refunded total, enforcing 0 <= total <= amount."""
    db = get_db()
    original = db.transactions.find_one({"_id": original_id, "user_id": user_id, "is_deleted": False}, session=s)
    if not original:
        raise NotFound("The original expense was not found.")
    if original["type"] != "expense":
        raise Conflict("Refunds can only be linked to expenses.", code="invalid_refund_link")
    if original["currency"] != currency:
        raise Conflict(f"The refund must be in {original['currency']}, the original expense's currency.",
                       code="currency_mismatch")
    if delta == 0:
        return original
    cond: dict[str, Any] = {"_id": original_id, "user_id": user_id, "is_deleted": False, "type": "expense"}
    if delta > 0:
        cond["$expr"] = {"$lte": [{"$add": ["$refunded_minor", delta]}, "$amount_minor"]}
    else:
        cond["refunded_minor"] = {"$gte": -delta}
    updated = db.transactions.find_one_and_update(
        cond, {"$inc": {"refunded_minor": delta, "version": 1}, "$set": {"updated_at": utcnow()}},
        session=s, return_document=ReturnDocument.AFTER)
    if not updated:
        remaining = original["amount_minor"] - original["refunded_minor"]
        raise Conflict(
            f"Refunds can't exceed the original expense. At most {from_minor(remaining, currency)} "
            f"{currency} can still be refunded.", code="refund_exceeds_original",
            details={"refundable_minor": remaining})
    audit.write(session=s, user_id=user_id, transaction_id=original_id, seq=updated["version"], event_type=event,
                changes={"refunded_minor": {"old": original["refunded_minor"], "new": updated["refunded_minor"]}},
                actor=actor, related_id=refund_id)
    return updated


# ---------------------------------------------------------------- create

def create(ctx_user_id: str, data: dict[str, Any], *, idempotency_key: str, actor: dict[str, Any],
           fp: str, server_fields: dict[str, Any] | None = None) -> tuple[dict[str, Any], bool]:
    """Create a ledger entry. Returns (document, replayed). `server_fields` lets trusted server code
    (recurring posting, future invoice module) set fields clients may not: source, recurring_id,
    occurrence_date, invoice_ref."""
    db = get_db()
    user_id = ctx_user_id

    def replay() -> tuple[dict[str, Any], bool] | None:
        prior = db.transactions.find_one({"user_id": user_id, "idempotency_key": idempotency_key})
        if prior is None:
            return None
        if prior.get("idempotency_fingerprint") != fp:
            raise Conflict("This Idempotency-Key was already used for a different request.",
                           code="idempotency_key_reused")
        log_event("ledger.idempotent_replay", user_id=user_id, transaction_id=prior["_id"])
        return prior, True

    hit = replay()
    if hit:
        return hit

    def txn(s: ClientSession) -> dict[str, Any]:
        now = utcnow()
        doc: dict[str, Any] = {
            "_id": new_id(), "user_id": user_id, "type": data["type"], "amount_minor": data["amount_minor"],
            "currency": data["currency"], "title": data.get("title"), "category_id": data.get("category_id"),
            "merchant": data.get("merchant"), "description": data.get("description"),
            "occurred_at": data["occurred_at"], "payment_method_id": data.get("payment_method_id"),
            "account_id": data.get("account_id"), "counter_account_id": data.get("counter_account_id"),
            "refund_of_id": data.get("refund_of_id"), "refunded_minor": 0, "notes": data.get("notes"),
            "tags": data.get("tags") or [], "attachment_ref": data.get("attachment_ref"),
            "status": data.get("status", "completed"), "source": data.get("source", "manual"),
            "invoice_ref": None, "recurring_id": None, "occurrence_date": None,
            "is_deleted": False, "deleted_at": None,
            "idempotency_key": idempotency_key, "idempotency_fingerprint": fp,
            "created_by": actor, "created_at": now, "updated_at": now, "version": 1,
        }
        if server_fields:
            doc.update(server_fields)
        doc["merchant_key"] = name_key(doc["merchant"]) if doc.get("merchant") else None
        doc["search_text"] = _search_text(doc)
        _validate(user_id, doc, None, s)
        if doc["type"] == "refund" and doc.get("refund_of_id"):
            original = _adjust_refunded(user_id, doc["refund_of_id"], doc["amount_minor"], doc["currency"],
                                        doc["_id"], "refund_linked", actor, s)
            if not doc.get("category_id"):
                doc["category_id"] = original.get("category_id")  # derived from the linked expense
        db.transactions.insert_one(doc, session=s)
        audit.write(session=s, user_id=user_id, transaction_id=doc["_id"], seq=1,
                    event_type=f"{doc['type']}_created", changes=audit.diff(None, doc), actor=actor,
                    related_id=doc.get("refund_of_id"))
        return doc

    try:
        doc = run_in_transaction(txn)
    except DuplicateKeyError:
        hit = replay()  # concurrent request with the same key won the race
        if hit:
            return hit
        raise
    log_event("ledger.transaction_created", user_id=user_id, transaction_id=doc["_id"], type=doc["type"],
              source=doc["source"])
    return doc, False


# ---------------------------------------------------------------- update

def update(ctx: AuthContext, txn_id: str, patch: dict[str, Any], expected_version: int,
           actor: dict[str, Any] | None = None) -> dict[str, Any]:
    actor = actor or user_actor(ctx)
    user_id = ctx.user_id
    db = get_db()

    def txn(s: ClientSession) -> dict[str, Any]:
        old = get_owned(user_id, txn_id, session=s)
        if old["version"] != expected_version:
            raise PreconditionFailed(details={"current_version": old["version"]})
        new = {**old, **patch}
        if new["type"] != old["type"]:
            if {old["type"], new["type"]} != {"expense", "income"}:
                raise Conflict("Only expenses and income can be switched. Delete and re-create transfers/refunds.",
                               code="type_change_not_allowed")
            if old["refunded_minor"] > 0:
                raise Conflict("This expense has refunds linked to it, so its type can't change.",
                               code="has_linked_refunds")
            if "category_id" not in patch and old.get("category_id"):
                raise ValidationFailed("Choose a category that matches the new type.",
                                       details={"category_id": ["Required when changing the type."]})
        if new["type"] == "expense" and old["refunded_minor"] > 0:
            if new["amount_minor"] < old["refunded_minor"]:
                raise Conflict(f"The amount can't be lower than the {from_minor(old['refunded_minor'], old['currency'])} "
                               "already refunded.", code="amount_below_refunded")
            if new["currency"] != old["currency"]:
                raise Conflict("The currency can't change while refunds are linked.", code="has_linked_refunds")
        _validate(user_id, new, old, s)

        if new["type"] == "refund":
            old_link, new_link = old.get("refund_of_id"), new.get("refund_of_id")
            if old_link and old_link == new_link:
                if new["currency"] != old["currency"] or new["amount_minor"] != old["amount_minor"]:
                    if new["currency"] != old["currency"]:
                        _adjust_refunded(user_id, old_link, -old["amount_minor"], old["currency"], txn_id,
                                         "refund_changed", actor, s)
                        _adjust_refunded(user_id, new_link, new["amount_minor"], new["currency"], txn_id,
                                         "refund_changed", actor, s)
                    else:
                        _adjust_refunded(user_id, new_link, new["amount_minor"] - old["amount_minor"],
                                         new["currency"], txn_id, "refund_changed", actor, s)
            else:
                if old_link:
                    _adjust_refunded(user_id, old_link, -old["amount_minor"], old["currency"], txn_id,
                                     "refund_unlinked", actor, s)
                if new_link:
                    _adjust_refunded(user_id, new_link, new["amount_minor"], new["currency"], txn_id,
                                     "refund_linked", actor, s)

        changes = audit.diff(old, new)
        if not changes:
            return old
        sets = {f: new.get(f) for f in changes if f in EDITABLE_FIELDS}
        sets["merchant_key"] = name_key(new["merchant"]) if new.get("merchant") else None
        sets["search_text"] = _search_text(new)
        sets["updated_at"] = utcnow()
        updated = db.transactions.find_one_and_update(
            {"_id": txn_id, "user_id": user_id, "version": expected_version, "is_deleted": False},
            {"$set": sets, "$inc": {"version": 1}}, session=s, return_document=ReturnDocument.AFTER)
        if not updated:
            raise PreconditionFailed()
        audit.write(session=s, user_id=user_id, transaction_id=txn_id, seq=updated["version"],
                    event_type=f"{updated['type']}_updated", changes=changes, actor=actor)
        return updated

    doc = run_in_transaction(txn)
    log_event("ledger.transaction_updated", user_id=user_id, transaction_id=txn_id, version=doc["version"])
    return doc


# ---------------------------------------------------------------- delete (soft)

def delete(ctx: AuthContext, txn_id: str, expected_version: int, *, with_refunds: bool,
           actor: dict[str, Any] | None = None) -> dict[str, Any]:
    """Soft-delete: the entry leaves every active view and total, but stays referable for audit and
    referential integrity (refund links, idempotency replays)."""
    actor = actor or user_actor(ctx)
    user_id = ctx.user_id
    db = get_db()

    def soft_delete(doc: dict[str, Any], version: int, s: ClientSession, related: str | None = None,
                    extra: dict[str, Any] | None = None) -> dict[str, Any]:
        now = utcnow()
        updated = db.transactions.find_one_and_update(
            {"_id": doc["_id"], "user_id": user_id, "version": version, "is_deleted": False},
            {"$set": {"is_deleted": True, "deleted_at": now, "updated_at": now, **(extra or {})},
             "$inc": {"version": 1}}, session=s, return_document=ReturnDocument.AFTER)
        if not updated:
            raise PreconditionFailed()
        audit.write(session=s, user_id=user_id, transaction_id=doc["_id"], seq=updated["version"],
                    event_type=f"{doc['type']}_deleted", changes={"is_deleted": {"old": False, "new": True}},
                    actor=actor, related_id=related)
        return updated

    def txn(s: ClientSession) -> dict[str, Any]:
        doc = get_owned(user_id, txn_id, session=s)
        if doc["version"] != expected_version:
            raise PreconditionFailed(details={"current_version": doc["version"]})
        if doc["type"] == "expense" and doc["refunded_minor"] > 0:
            refunds = list(db.transactions.find({"refund_of_id": txn_id, "user_id": user_id, "is_deleted": False},
                                                {"_id": 1, "version": 1, "type": 1}, session=s).limit(500))
            if not with_refunds:
                raise Conflict("This expense has linked refunds. Delete them too, or unlink them first.",
                               code="has_linked_refunds", details={"refund_ids": [r["_id"] for r in refunds]})
            for r in refunds:
                soft_delete(r, r["version"], s, related=txn_id)
            return soft_delete(doc, expected_version, s, extra={"refunded_minor": 0})
        if doc["type"] == "refund" and doc.get("refund_of_id"):
            _adjust_refunded(user_id, doc["refund_of_id"], -doc["amount_minor"], doc["currency"], txn_id,
                             "refund_unlinked", actor, s)
        return soft_delete(doc, expected_version, s, related=doc.get("refund_of_id"))

    doc = run_in_transaction(txn)
    log_event("ledger.transaction_deleted", user_id=user_id, transaction_id=txn_id, type=doc["type"])
    return doc


def linked_refunds(user_id: str, expense_id: str) -> list[dict[str, Any]]:
    return list(get_db().transactions.find({"user_id": user_id, "refund_of_id": expense_id, "is_deleted": False})
                .sort("occurred_at", 1).limit(500))
