"""Wires the ledger into Module 1's extension points (data export, deletion, account-usage checks)."""

from __future__ import annotations

from app.accounts import service as accounts
from app.core import lifecycle
from app.db import get_db


def _account_in_use(user_id: str, account_id: str) -> bool:
    db = get_db()
    q = {"user_id": user_id, "$or": [{"account_id": account_id}, {"counter_account_id": account_id}]}
    return (db.transactions.find_one(q, {"_id": 1}) is not None
            or db.recurring_rules.find_one({"user_id": user_id, "account_id": account_id}, {"_id": 1}) is not None)


def _exporter(user_id: str):  # noqa: ANN202
    db = get_db()
    hidden = {"search_text": 0, "idempotency_fingerprint": 0}
    yield "categories", db.categories.find({"user_id": user_id}).sort("created_at", 1)
    yield "payment_methods", db.payment_methods.find({"user_id": user_id}).sort("created_at", 1)
    yield "transactions", db.transactions.find({"user_id": user_id}, hidden).sort("occurred_at", 1).batch_size(500)
    yield "recurring_rules", db.recurring_rules.find({"user_id": user_id}, {"idempotency_fingerprint": 0})
    yield "transaction_audit", db.transaction_audit.find({"user_id": user_id}).sort("created_at", 1).batch_size(500)


def _deleter(user_id: str) -> dict[str, int]:
    db = get_db()
    return {  # children first; each call is idempotent
        "transaction_audit": db.transaction_audit.delete_many({"user_id": user_id}).deleted_count,
        "transactions": db.transactions.delete_many({"user_id": user_id}).deleted_count,
        "recurring_rules": db.recurring_rules.delete_many({"user_id": user_id}).deleted_count,
        "payment_methods": db.payment_methods.delete_many({"user_id": user_id}).deleted_count,
        "categories": db.categories.delete_many({"user_id": user_id}).deleted_count,
    }


accounts.register_usage_checker(_account_in_use)
lifecycle.register("ledger", exporter=_exporter, deleter=_deleter, order=100)
