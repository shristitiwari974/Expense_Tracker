"""Transaction audit history.

One audit row per change to a ledger entry, written in the SAME MongoDB transaction as the change
(so history and ledger can never disagree). `seq` equals the transaction's `version` after the
change, giving a strict per-transaction order enforced by a unique (transaction_id, seq) index.

The actor records who/what made the change: {"type": "user" | "system" | "recurring" | "ai_agent",
"id": ...}. Future AI tooling must call ledger services (which write audit rows) and never this
collection directly; there is no API that updates or deletes audit rows.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from pymongo.client_session import ClientSession

from app.core.logging import request_id_var
from app.core.util import new_id, utcnow
from app.db import get_db

AUDITED_FIELDS = ("type", "amount_minor", "currency", "title", "category_id", "merchant", "description",
                  "occurred_at", "payment_method_id", "account_id", "counter_account_id", "refund_of_id",
                  "refunded_minor", "notes", "tags", "attachment_ref", "status", "invoice_ref")


def _plain(v: Any) -> Any:
    return v.isoformat() if isinstance(v, datetime) else v


def diff(before: dict[str, Any] | None, after: dict[str, Any]) -> dict[str, dict[str, Any]]:
    changes: dict[str, dict[str, Any]] = {}
    for f in AUDITED_FIELDS:
        old = before.get(f) if before else None
        new = after.get(f)
        if old != new and not (before is None and new in (None, [], 0)):
            changes[f] = {"old": _plain(old), "new": _plain(new)}
    return changes


def write(*, session: ClientSession, user_id: str, transaction_id: str, seq: int, event_type: str,
          changes: dict[str, dict[str, Any]], actor: dict[str, Any], related_id: str | None = None) -> None:
    get_db().transaction_audit.insert_one({
        "_id": new_id(), "user_id": user_id, "transaction_id": transaction_id, "seq": seq,
        "event_type": event_type, "changed_fields": sorted(changes), "changes": changes,
        "related_transaction_id": related_id, "actor": actor, "request_id": request_id_var.get(),
        "created_at": utcnow(),
    }, session=session)


def history(user_id: str, transaction_id: str, limit: int = 200) -> list[dict[str, Any]]:
    return list(get_db().transaction_audit.find({"user_id": user_id, "transaction_id": transaction_id})
                .sort("seq", 1).limit(limit))
