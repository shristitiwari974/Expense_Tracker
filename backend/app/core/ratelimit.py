"""Fixed-window rate limiting persisted in MongoDB (works across multiple API instances).

Documents: {_id: "<scope>:<key>:<window_start_epoch>", count, expires_at}. A TTL index on
`expires_at` removes old windows automatically. Keys that contain identities (emails) are
SHA-256 hashed so the collection never stores raw addresses.
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime, timedelta

from pymongo import ReturnDocument

from app.core.errors import RateLimited
from app.db import get_db


def _key(scope: str, key: str, window_seconds: int, now: datetime) -> tuple[str, datetime]:
    start = int(now.timestamp()) // window_seconds * window_seconds
    digest = hashlib.sha256(key.encode()).hexdigest()[:32]
    window_end = datetime.fromtimestamp(start + window_seconds, UTC)
    return f"{scope}:{digest}:{start}", window_end


def hit(scope: str, key: str, *, limit: int, window_seconds: int) -> int:
    """Count one event; raise RateLimited if the limit for the current window is exceeded."""
    now = datetime.now(UTC)
    doc_id, window_end = _key(scope, key, window_seconds, now)
    doc = get_db().rate_limits.find_one_and_update(
        {"_id": doc_id},
        {"$inc": {"count": 1}, "$setOnInsert": {"expires_at": window_end + timedelta(seconds=5)}},
        upsert=True,
        return_document=ReturnDocument.AFTER,
    )
    count = int(doc["count"])
    if count > limit:
        raise RateLimited(retry_after=max(1, int((window_end - now).total_seconds())))
    return count


def peek(scope: str, key: str, *, window_seconds: int) -> int:
    now = datetime.now(UTC)
    doc_id, _ = _key(scope, key, window_seconds, now)
    doc = get_db().rate_limits.find_one({"_id": doc_id}, {"count": 1})
    return int(doc["count"]) if doc else 0


def check(scope: str, key: str, *, limit: int, window_seconds: int) -> None:
    """Raise RateLimited if the window already holds >= limit events (does not count a new one)."""
    if peek(scope, key, window_seconds=window_seconds) >= limit:
        now = datetime.now(UTC)
        _, window_end = _key(scope, key, window_seconds, now)
        raise RateLimited(retry_after=max(1, int((window_end - now).total_seconds())))


def clear(scope: str, key: str, *, window_seconds: int) -> None:
    now = datetime.now(UTC)
    doc_id, _ = _key(scope, key, window_seconds, now)
    get_db().rate_limits.delete_one({"_id": doc_id})
