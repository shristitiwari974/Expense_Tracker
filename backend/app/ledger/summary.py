"""Deterministic ledger totals (the accounting rules in one place).

For a period and ONE currency (amounts in different currencies are never added together):
  expense_total   = sum(completed, live expenses)
  refund_total    = sum(completed, live refunds)       linked AND unlinked refunds both reduce spending
  net_spending    = expense_total - refund_total
  income_total    = sum(completed, live income)         refunds are never income
  net_cash_flow   = income_total - net_spending          NOT a bank balance
Excluded: transfers (moves between own accounts), pending entries (e.g. unpaid invoices), deleted
entries. Everything is integer minor units summed by the database.
This is the Module 2 primitive the home screen uses; richer reports belong to the Reports module.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from app.db import get_db


def totals(user_id: str, currency: str, start: datetime | None, end: datetime | None) -> dict[str, Any]:
    match: dict[str, Any] = {"user_id": user_id, "is_deleted": False, "status": "completed", "currency": currency}
    rng: dict[str, Any] = {}
    if start:
        rng["$gte"] = start
    if end:
        rng["$lt"] = end
    if rng:
        match["occurred_at"] = rng
    sums = {"expense": 0, "income": 0, "refund": 0, "transfer": 0}
    counts = dict.fromkeys(sums, 0)
    for row in get_db().transactions.aggregate([
        {"$match": match},
        {"$group": {"_id": "$type", "total": {"$sum": "$amount_minor"}, "n": {"$sum": 1}}},
    ]):
        sums[row["_id"]] = int(row["total"])
        counts[row["_id"]] = int(row["n"])
    net_spending = sums["expense"] - sums["refund"]
    return {
        "currency": currency,
        "expense_total_minor": sums["expense"],
        "refund_total_minor": sums["refund"],
        "net_spending_minor": net_spending,
        "income_total_minor": sums["income"],
        "net_cash_flow_minor": sums["income"] - net_spending,
        "transfer_count": counts["transfer"],
        "transaction_count": counts["expense"] + counts["income"] + counts["refund"],
    }


def category_breakdown(user_id: str, currency: str, start: Any, end: Any) -> dict[str | None, int]:
    """Net spending per category (expenses minus refunds), integer minor units, summed by MongoDB.
    A refund counts against its own category, else the category of the expense it refunds. The values
    always add up to summary.totals()'s net_spending for the same period."""
    db = get_db()
    match = {"user_id": user_id, "is_deleted": False, "status": "completed", "currency": currency,
             "occurred_at": {"$gte": start, "$lt": end}}
    out: dict[str | None, int] = {}
    for row in db.transactions.aggregate([
        {"$match": {**match, "type": "expense"}},
        {"$group": {"_id": "$category_id", "total": {"$sum": "$amount_minor"}}},
    ]):
        out[row["_id"]] = out.get(row["_id"], 0) + int(row["total"])
    for row in db.transactions.aggregate([
        {"$match": {**match, "type": "refund"}},
        {"$lookup": {"from": "transactions", "localField": "refund_of_id", "foreignField": "_id", "as": "orig",
                     "pipeline": [{"$match": {"user_id": user_id}}, {"$project": {"category_id": 1}}]}},
        {"$project": {"amount_minor": 1,
                      "cat": {"$ifNull": ["$category_id", {"$arrayElemAt": ["$orig.category_id", 0]}]}}},
        {"$group": {"_id": "$cat", "total": {"$sum": "$amount_minor"}}},
    ]):
        out[row["_id"]] = out.get(row["_id"], 0) - int(row["total"])
    return out
