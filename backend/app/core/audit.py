"""Security / account audit events (Module 1). Ledger changes use ledger.audit instead.

Stored in `audit_events`. Metadata is passed through the same redaction rules as logs, so secrets
never land here. Users can read their own events via the data export only; there is no API to
modify or delete individual events (they are removed only by the account-deletion lifecycle).
"""

from __future__ import annotations

from typing import Any

from pymongo.client_session import ClientSession

from app.core.logging import _sanitize, log_event, request_id_var
from app.core.util import new_id, utcnow
from app.db import get_db


def record(
    event_type: str,
    *,
    user_id: str | None,
    session: ClientSession | None = None,
    ip: str | None = None,
    **metadata: Any,
) -> None:
    clean = {k: _sanitize(k, v) for k, v in metadata.items()}
    doc = {
        "_id": new_id(),
        "user_id": user_id,
        "event_type": event_type,
        "metadata": clean,
        "ip": ip,
        "request_id": request_id_var.get(),
        "created_at": utcnow(),
    }
    get_db().audit_events.insert_one(doc, session=session)
    log_event(event_type, user_id=user_id, **clean)
