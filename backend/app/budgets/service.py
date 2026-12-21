"""Monthly budgets: storage rules and the "how much of it is used" maths.

A budget is a monthly limit in ONE currency, either overall (category_id = None) or for one expense
category. It is not tied to a month: the same limit applies to every month, and its status is worked
out for whichever month is asked for.

Spending is never computed here. It comes from the ledger's own totals (`summary.totals`, the same
numbers GET /transactions/summary returns) and per-category breakdown (`summary.category_breakdown`,
the same one the assistant uses), so a budget can never disagree with the rest of the app:
net spending = completed, live expenses minus refunds; a refund counts against the category of the
expense it refunds. Amounts in other currencies are never mixed in.
"""

from __future__ import annotations

from datetime import date
from decimal import ROUND_HALF_EVEN, Decimal
from typing import Any

from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.auth.service import AuthContext
from app.core import audit as security_audit
from app.core import lifecycle
from app.core.errors import Conflict, NotFound, PreconditionFailed, ValidationFailed
from app.core.money import from_minor
from app.core.util import local_day_end_exclusive_utc, local_day_start_utc, new_id, utcnow
from app.db import get_db
from app.ledger import categories, summary

MAX_BUDGETS_PER_USER = 300
WARNING_PERCENT = 80


# ---------------------------------------------------------------- pure helpers (unit-tested)

def month_bounds(year: int, month: int) -> tuple[date, date]:
    """First and last local date of a calendar month."""
    first = date(year, month, 1)
    nxt = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    return first, date.fromordinal(nxt.toordinal() - 1)


def percent_used(spent_minor: int, amount_minor: int) -> str:
    return str((Decimal(spent_minor) * 100 / Decimal(amount_minor)).quantize(Decimal("0.1"), rounding=ROUND_HALF_EVEN))


def budget_status(spent_minor: int, amount_minor: int) -> str:
    if spent_minor > amount_minor:
        return "over"
    if spent_minor * 100 >= amount_minor * WARNING_PERCENT:  # integer maths, no rounding at the edge
        return "warning"
    return "ok"


# ---------------------------------------------------------------- reads

def get_owned(user_id: str, budget_id: str) -> dict[str, Any]:
    doc = get_db().budgets.find_one({"_id": budget_id, "user_id": user_id})
    if not doc:
        raise NotFound("Budget not found.")
    return doc


def _cat_ref(cid: str, cats: dict[str, dict[str, Any]]) -> dict[str, Any]:
    c = cats.get(cid)
    if not c:  # the category is no longer visible; keep the id so the client can still show the row
        return {"id": cid, "name": "Unknown category", "color": None, "icon": None}
    return {"id": cid, "name": c["name"], "color": c.get("color"), "icon": c.get("icon")}


def _status_out(doc: dict[str, Any], spent: int, cats: dict[str, dict[str, Any]]) -> dict[str, Any]:
    amount, cur = doc["amount_minor"], doc["currency"]
    return {
        "id": doc["_id"],
        "category": _cat_ref(doc["category_id"], cats) if doc["category_id"] else None,
        "amount_minor": amount, "amount": from_minor(amount, cur), "currency": cur,
        "spent_minor": spent, "remaining_minor": amount - spent,
        "percent_used": percent_used(spent, amount), "status": budget_status(spent, amount),
        "version": doc["version"], "created_at": doc["created_at"], "updated_at": doc["updated_at"],
    }


def overview(user_id: str, tz: str, currency: str, year: int, month: int) -> dict[str, Any]:
    first, last = month_bounds(year, month)
    start, end = local_day_start_utc(first, tz), local_day_end_exclusive_utc(last, tz)
    docs = list(get_db().budgets.find({"user_id": user_id, "currency": currency}).limit(MAX_BUDGETS_PER_USER))
    total = summary.totals(user_id, currency, start, end)["net_spending_minor"]
    cat_docs = [d for d in docs if d["category_id"]]
    by_cat = summary.category_breakdown(user_id, currency, start, end) if cat_docs else {}
    cats = categories.names_by_id(user_id, {d["category_id"] for d in cat_docs})
    overall = next((d for d in docs if d["category_id"] is None), None)
    rows = [_status_out(d, by_cat.get(d["category_id"], 0), cats) for d in cat_docs]
    rows.sort(key=lambda r: (-Decimal(r["percent_used"]), r["category"]["name"].casefold(), r["id"]))
    return {
        "month": f"{year:04d}-{month:02d}", "currency": currency,
        "date_from": first, "date_to": last,
        "overall": _status_out(overall, total, cats) if overall else None,
        "categories": rows, "total_spent_minor": total,
    }


def status_for(user_id: str, tz: str, doc: dict[str, Any], year: int, month: int) -> dict[str, Any]:
    first, last = month_bounds(year, month)
    start, end = local_day_start_utc(first, tz), local_day_end_exclusive_utc(last, tz)
    cid, cur = doc["category_id"], doc["currency"]
    if cid is None:
        spent = summary.totals(user_id, cur, start, end)["net_spending_minor"]
    else:
        spent = summary.category_breakdown(user_id, cur, start, end).get(cid, 0)
    cats = categories.names_by_id(user_id, {cid}) if cid else {}
    return _status_out(doc, spent, cats)


# ---------------------------------------------------------------- writes

def _check_category(user_id: str, category_id: str) -> None:
    cat = categories.get_visible(user_id, category_id)  # 404 for other users' / unknown categories
    if cat["kind"] != "expense":
        raise ValidationFailed("Budgets can only be set on expense categories.", code="category_kind_mismatch",
                               details={"category_id": ["Must be an expense category."]})
    if cat["is_archived"]:
        raise ValidationFailed("This category is archived. Restore it to budget for it.", code="category_archived",
                               details={"category_id": ["Category is archived."]})


def create(ctx: AuthContext, *, category_id: str | None, currency: str, amount_minor: int,
           ip: str | None) -> dict[str, Any]:
    db = get_db()
    if category_id is not None:
        _check_category(ctx.user_id, category_id)
    if db.budgets.count_documents({"user_id": ctx.user_id}) >= MAX_BUDGETS_PER_USER:
        raise Conflict(f"You can have at most {MAX_BUDGETS_PER_USER} budgets.", code="limit_reached")
    now = utcnow()
    doc = {"_id": new_id(), "user_id": ctx.user_id, "category_id": category_id, "currency": currency,
           "amount_minor": amount_minor, "created_at": now, "updated_at": now, "version": 1}
    try:
        db.budgets.insert_one(doc)
    except DuplicateKeyError as exc:
        what = "this category" if category_id else "your overall spending"
        raise Conflict(f"You already have a {currency} budget for {what}. Edit it instead.",
                       code="budget_exists") from exc
    security_audit.record("budget.created", user_id=ctx.user_id, ip=ip, budget_id=doc["_id"],
                          category_id=category_id, currency=currency)
    return doc


def _versioned(user_id: str, budget_id: str, version: int) -> None:
    """Called when a versioned write matched nothing: 404 if it isn't ours, else a stale version."""
    get_owned(user_id, budget_id)
    raise PreconditionFailed()


def update(ctx: AuthContext, budget_id: str, *, amount_minor: int, version: int, ip: str | None) -> dict[str, Any]:
    doc = get_db().budgets.find_one_and_update(
        {"_id": budget_id, "user_id": ctx.user_id, "version": version},
        {"$set": {"amount_minor": amount_minor, "updated_at": utcnow()}, "$inc": {"version": 1}},
        return_document=ReturnDocument.AFTER)
    if doc is None:
        _versioned(ctx.user_id, budget_id, version)
    security_audit.record("budget.updated", user_id=ctx.user_id, ip=ip, budget_id=budget_id)
    return doc  # type: ignore[return-value]


def delete(ctx: AuthContext, budget_id: str, *, version: int, ip: str | None) -> None:
    res = get_db().budgets.delete_one({"_id": budget_id, "user_id": ctx.user_id, "version": version})
    if res.deleted_count == 0:
        _versioned(ctx.user_id, budget_id, version)
    security_audit.record("budget.deleted", user_id=ctx.user_id, ip=ip, budget_id=budget_id)


# ---------------------------------------------------------------- data export / account deletion

def _exporter(user_id: str):  # noqa: ANN202
    yield "budgets", get_db().budgets.find({"user_id": user_id}).sort("created_at", 1)


def _deleter(user_id: str) -> dict[str, int]:
    return {"budgets": get_db().budgets.delete_many({"user_id": user_id}).deleted_count}


lifecycle.register("budgets", exporter=_exporter, deleter=_deleter, order=90)
