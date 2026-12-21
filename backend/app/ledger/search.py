"""Database-backed transaction search, filtering, sorting and keyset pagination.

Every query starts with {user_id, is_deleted: False}, which is also the prefix of the main
indexes, so a user's search only ever touches that user's index range. Free-text search is a
case-insensitive *escaped* substring match on a precomputed `search_text` field (user input is
never interpreted as a regex or operator). Pagination is keyset-based (no skip), with `_id` as the
tie-breaker so ordering is stable even for equal dates/amounts.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

from app.core.errors import ValidationFailed
from app.core.util import decode_cursor, encode_cursor
from app.db import get_db

SORTS: dict[str, tuple[str, int]] = {
    "date_desc": ("occurred_at", -1), "date_asc": ("occurred_at", 1),
    "amount_desc": ("amount_minor", -1), "amount_asc": ("amount_minor", 1),
}
MAX_LIMIT = 100


def build_filter(user_id: str, f: dict[str, Any]) -> dict[str, Any]:
    q: dict[str, Any] = {"user_id": user_id, "is_deleted": False}
    if f.get("types"):
        q["type"] = {"$in": f["types"]}
    if f.get("category_ids"):
        q["category_id"] = {"$in": f["category_ids"]}
    if f.get("account_ids"):
        q["$or"] = [{"account_id": {"$in": f["account_ids"]}}, {"counter_account_id": {"$in": f["account_ids"]}}]
    if f.get("payment_method_ids"):
        q["payment_method_id"] = {"$in": f["payment_method_ids"]}
    if f.get("currency"):
        q["currency"] = f["currency"]
    if f.get("statuses"):
        q["status"] = {"$in": f["statuses"]}
    if f.get("merchant_key"):
        q["merchant_key"] = f["merchant_key"]
    if f.get("tag"):
        q["tags"] = f["tag"]
    rng: dict[str, Any] = {}
    if f.get("from_utc"):
        rng["$gte"] = f["from_utc"]
    if f.get("to_utc"):
        rng["$lt"] = f["to_utc"]
    if rng:
        q["occurred_at"] = rng
    amt: dict[str, Any] = {}
    if f.get("min_minor") is not None:
        amt["$gte"] = f["min_minor"]
    if f.get("max_minor") is not None:
        amt["$lte"] = f["max_minor"]
    if amt:
        q["amount_minor"] = amt
    if f.get("q"):
        q["search_text"] = {"$regex": re.escape(f["q"].casefold())}
    return q


def search(user_id: str, f: dict[str, Any], sort: str, limit: int, cursor: str | None
           ) -> tuple[list[dict[str, Any]], str | None]:
    if sort not in SORTS:
        raise ValidationFailed(details={"sort": [f"Must be one of {sorted(SORTS)}."]})
    field, direction = SORTS[sort]
    limit = max(1, min(limit, MAX_LIMIT))
    q = build_filter(user_id, f)
    if cursor:
        try:
            c = decode_cursor(cursor)
            if c.get("s") != sort:
                raise ValueError
            val = datetime.fromisoformat(c["v"]) if field == "occurred_at" else int(c["v"])
            if isinstance(val, datetime) and val.tzinfo is None:
                val = val.replace(tzinfo=UTC)
            last_id = str(c["id"])
        except (ValueError, KeyError, TypeError) as exc:
            raise ValidationFailed(details={"cursor": ["Invalid cursor."]}) from exc
        op = "$lt" if direction == -1 else "$gt"
        keyset = {"$or": [{field: {op: val}}, {field: val, "_id": {op: last_id}}]}
        q = {"$and": [q, keyset]}
    rows = list(get_db().transactions.find(q, {"idempotency_fingerprint": 0, "search_text": 0})
                .sort([(field, direction), ("_id", direction)]).limit(limit + 1))
    next_cursor = None
    if len(rows) > limit:
        rows = rows[:limit]
        last = rows[-1]
        v = last[field].isoformat() if field == "occurred_at" else last[field]
        next_cursor = encode_cursor({"s": sort, "v": v, "id": last["_id"]})
    return rows, next_cursor
