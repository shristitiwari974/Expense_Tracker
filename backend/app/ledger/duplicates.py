"""Explainable potential-duplicate detection (advisory only - never blocks or deletes anything).

A live entry is a *candidate* when ALL of these hold:
  * same owner, same type, same currency, same exact amount_minor;
  * occurred within +/- 24 hours of the new entry;
  * merchants are compatible: equal (case/space-insensitive) or at least one side has none;
  * accounts are compatible: equal or at least one side has none (for transfers: same direction).
Each candidate is returned with human-readable reasons and a strength:
  * "high"   - within 10 minutes AND (same merchant or same account/payment method)
  * "medium" - everything else that matched
Legitimate repeats (e.g. two Rs.20 teas at different shops, or the same coffee on different days)
are not flagged because merchant or the 24h window differs.
"""

from __future__ import annotations

from datetime import datetime, timedelta
from typing import Any

from app.core.util import name_key
from app.db import get_db

WINDOW = timedelta(hours=24)
CLOSE = timedelta(minutes=10)
MAX_RESULTS = 5


def find(user_id: str, cand: dict[str, Any], exclude_id: str | None = None) -> list[dict[str, Any]]:
    occurred: datetime = cand["occurred_at"]
    q: dict[str, Any] = {
        "user_id": user_id, "is_deleted": False, "type": cand["type"], "amount_minor": cand["amount_minor"],
        "currency": cand["currency"], "occurred_at": {"$gte": occurred - WINDOW, "$lte": occurred + WINDOW},
    }
    if exclude_id:
        q["_id"] = {"$ne": exclude_id}
    rows = get_db().transactions.find(q).sort("occurred_at", 1).limit(50)
    m_key = name_key(cand["merchant"]) if cand.get("merchant") else None
    results = []
    for r in rows:
        reasons = [f"Same amount and type ({r['type']})"]
        if m_key and r.get("merchant_key"):
            if r["merchant_key"] != m_key:
                continue
            reasons.append(f"Same merchant ({r['merchant']})")
        if cand.get("account_id") and r.get("account_id"):
            if r["account_id"] != cand["account_id"]:
                continue
            reasons.append("Same account")
        if cand["type"] == "transfer" and r.get("counter_account_id") != cand.get("counter_account_id"):
            continue
        if cand.get("payment_method_id") and r.get("payment_method_id") == cand["payment_method_id"]:
            reasons.append("Same payment method")
        gap = abs(r["occurred_at"] - occurred)
        minutes = int(gap.total_seconds() // 60)
        reasons.append("Same time" if minutes == 0 else f"{minutes} min apart" if minutes < 120
                       else f"{minutes // 60} h apart")
        strong_match = any(x.startswith(("Same merchant", "Same account", "Same payment")) for x in reasons)
        results.append({"transaction": r, "reasons": reasons,
                        "strength": "high" if gap <= CLOSE and strong_match else "medium"})
        if len(results) >= MAX_RESULTS:
            break
    results.sort(key=lambda x: (x["strength"] != "high", abs(x["transaction"]["occurred_at"] - occurred)))
    return results
