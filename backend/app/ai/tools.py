"""The five approved AI tools.

The model never touches the database. It can only ask for one of these tools by name; every request
is validated here (strict Pydantic models, unknown fields rejected), then carried out through the
same ledger services the app's own screens use - so ownership checks, category/account rules,
idempotency, optimistic concurrency and the audit log all apply exactly as for a manual entry.

  create_expense       save one expense (idempotent per chat request)
  search_transactions  read the user's own transactions
  update_transaction   change one expense/income; never guesses between several matches
  delete_transaction   NEVER deletes: it only proposes a deletion the user must confirm in the app
  get_spending_summary totals computed by the database in integer minor units - not by the model

Each tool returns JSON for the model, and appends a structured `action` (built from the stored
records) that the app shows as a card. The cards are what the user can trust, whatever the reply says.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date as Date
from datetime import timedelta
from decimal import ROUND_HALF_EVEN, Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator, model_validator
from pymongo.errors import PyMongoError

from app.accounts import service as accounts
from app.auth.service import AuthContext
from app.core.errors import AppError, NotFound, PreconditionFailed
from app.core.logging import log_event
from app.core.money import MoneyError, from_minor, to_minor
from app.core.util import (
    clean_text,
    local_day_end_exclusive_utc,
    local_day_start_utc,
    name_key,
    utcnow,
)
from app.db import get_db
from app.ledger import categories, duplicates, search, summary
from app.ledger import transactions as ledger
from app.ledger.router import _outs

MAX_SEARCH_RESULTS = 10
MAX_CANDIDATES = 5


class ToolError(Exception):
    """A problem the model should read and explain to the user (nothing was changed)."""

    def __init__(self, message: str, code: str = "tool_error"):
        super().__init__(message)
        self.message = message
        self.code = code


@dataclass
class ToolContext:
    auth: AuthContext
    conversation_id: str
    turn_key: str          # the chat request's Idempotency-Key; derives each write's ledger key
    today: Date            # the user's local date
    tz: str
    currency: str
    create_seq: int = 0
    actions: list[dict[str, Any]] = field(default_factory=list)


@dataclass
class ToolOutput:
    content: str           # JSON text returned to the model as the tool_result
    is_error: bool = False


def ai_actor(auth: AuthContext) -> dict[str, Any]:
    """Audit-log actor for changes made through the assistant (on the user's own authority)."""
    return {"type": "ai_agent", "id": auth.user_id, "session_id": auth.session_id}


# ---------------------------------------------------------------- argument models

def _amount_input(v: Any) -> Any:
    """Accept "250.50", 250 or 250.5 from the model; every value is then checked by money.to_minor,
    which rejects (never rounds) anything the currency can't represent exactly."""
    if v is None or isinstance(v, str):
        return v
    if isinstance(v, bool):
        raise ValueError("must be an amount such as \"250.50\"")
    if isinstance(v, int):
        return str(v)
    if isinstance(v, float):
        return repr(v)  # shortest round-trip form, i.e. the digits the model wrote
    raise ValueError("must be an amount such as \"250.50\"")


class _Args(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class CreateExpenseArgs(_Args):
    amount: str = Field(min_length=1, max_length=24)
    category: str | None = Field(default=None, max_length=60)
    title: str | None = Field(default=None, max_length=120)
    merchant: str | None = Field(default=None, max_length=120)
    date: Date | None = None
    account: str | None = Field(default=None, max_length=60)
    notes: str | None = Field(default=None, max_length=500)

    _a = field_validator("amount", mode="before")(classmethod(lambda cls, v: _amount_input(v)))  # type: ignore[arg-type]


TxnType = Literal["expense", "income", "refund", "transfer"]
Sort = Literal["newest", "oldest", "largest", "smallest"]
_SORTS = {"newest": "date_desc", "oldest": "date_asc", "largest": "amount_desc", "smallest": "amount_asc"}


class SearchArgs(_Args):
    query: str | None = Field(default=None, max_length=100)
    type: TxnType | None = None
    category: str | None = Field(default=None, max_length=60)
    date_from: Date | None = None
    date_to: Date | None = None
    min_amount: str | None = Field(default=None, max_length=24)
    max_amount: str | None = Field(default=None, max_length=24)
    sort: Sort = "newest"
    limit: int = Field(default=5, ge=1, le=MAX_SEARCH_RESULTS)

    _a = field_validator("min_amount", "max_amount", mode="before")(  # type: ignore[arg-type]
        classmethod(lambda cls, v: _amount_input(v)))

    @model_validator(mode="after")
    def _dates(self) -> SearchArgs:
        if self.date_from and self.date_to and self.date_to < self.date_from:
            raise ValueError("date_to must be on or after date_from")
        return self


class _Target(_Args):
    """Which transaction: an id from an earlier search/result, or details to match."""

    transaction_id: str | None = Field(default=None, max_length=64)
    match_text: str | None = Field(default=None, max_length=100)
    match_date: Date | None = None
    match_amount: str | None = Field(default=None, max_length=24)
    match_category: str | None = Field(default=None, max_length=60)
    match_type: Literal["expense", "income"] = "expense"
    latest: bool = False

    _a = field_validator("match_amount", mode="before")(classmethod(lambda cls, v: _amount_input(v)))  # type: ignore[arg-type]


class UpdateArgs(_Target):
    expected_version: int | None = Field(default=None, ge=1)
    new_amount: str | None = Field(default=None, max_length=24)
    new_title: str | None = Field(default=None, max_length=120)
    new_category: str | None = Field(default=None, max_length=60)
    new_merchant: str | None = Field(default=None, max_length=120)
    new_date: Date | None = None
    new_notes: str | None = Field(default=None, max_length=500)

    _n = field_validator("new_amount", mode="before")(classmethod(lambda cls, v: _amount_input(v)))  # type: ignore[arg-type]

    @model_validator(mode="after")
    def _has_change(self) -> UpdateArgs:
        if not any(v is not None for v in (self.new_amount, self.new_title, self.new_category, self.new_merchant,
                                           self.new_date, self.new_notes)):
            raise ValueError("give at least one new_* field to change")
        return self


class DeleteArgs(_Target):
    pass


Period = Literal["today", "yesterday", "this_week", "last_week", "this_month", "last_month", "this_year",
                 "last_30_days", "custom"]


class SummaryArgs(_Args):
    period: Period = "this_month"
    date_from: Date | None = None
    date_to: Date | None = None
    category: str | None = Field(default=None, max_length=60)
    compare_with_previous: bool = False
    top_expenses: int = Field(default=0, ge=0, le=MAX_SEARCH_RESULTS)

    @model_validator(mode="after")
    def _custom(self) -> SummaryArgs:
        if self.period == "custom":
            if not (self.date_from and self.date_to):
                raise ValueError("period 'custom' needs date_from and date_to")
            if self.date_to < self.date_from:
                raise ValueError("date_to must be on or after date_from")
            if (self.date_to - self.date_from).days > 366:
                raise ValueError("a custom period can be at most one year")
        elif self.date_from or self.date_to:
            raise ValueError("date_from/date_to are only used with period 'custom'")
        return self


# ---------------------------------------------------------------- shared helpers

def _minor(amount: str, currency: str, label: str = "amount") -> int:
    try:
        return to_minor(amount, currency)
    except MoneyError as e:
        raise ToolError(f"Invalid {label} '{amount}': {e}", code="invalid_amount") from e


def _not_future(ctx: ToolContext, d: Date) -> None:
    if d > ctx.today:
        raise ToolError(f"{d.isoformat()} is in the future (today is {ctx.today.isoformat()}).", code="future_date")


def _midday_utc(d: Date, tz: str) -> Any:
    return local_day_start_utc(d, tz) + timedelta(hours=12)


def _resolve_category(ctx: ToolContext, name: str, kind: str | None) -> dict[str, Any]:
    cats = categories.list_categories(ctx.auth.user_id, kind, include_archived=False)
    k = name_key(name)
    exact = [c for c in cats if name_key(c["name"]) == k]
    if exact:
        return exact[0]
    partial = [c for c in cats if k and (k in name_key(c["name"]) or name_key(c["name"]) in k)]
    if len(partial) == 1:
        return partial[0]
    names = ", ".join(c["name"] for c in cats)
    raise ToolError(f"No single {kind or ''} category matches '{name}'. Choose one of: {names}.".replace("  ", " "),
                    code="unknown_category")


def _resolve_account(ctx: ToolContext, name: str) -> dict[str, Any]:
    accs = accounts.list_accounts(ctx.auth.user_id, include_inactive=False)
    k = name_key(name)
    exact = [a for a in accs if name_key(a["name"]) == k]
    partial = exact or [a for a in accs if k and k in name_key(a["name"])]
    if len(partial) == 1:
        return partial[0]
    names = ", ".join(a["name"] for a in accs) or "(no accounts set up)"
    raise ToolError(f"No single account matches '{name}'. Accounts: {names}.", code="unknown_account")


def _cards(ctx: ToolContext, docs: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [o.model_dump(mode="json") for o in _outs(ctx.auth, docs)] if docs else []


def _brief(card: dict[str, Any]) -> dict[str, Any]:
    """What the model sees about a transaction: enough to talk about it and to refer back to it."""
    return {
        "transaction_id": card["id"], "version": card["version"], "type": card["type"],
        "date": card["occurred_on_local"], "title": card["display_title"],
        "amount": card["amount"], "currency": card["currency"],
        "category": (card.get("category") or {}).get("name"), "merchant": card.get("merchant"),
        "account": (card.get("account") or {}).get("name"),
    }


def _fmt(minor: int, currency: str) -> str:
    return from_minor(minor, currency)


# ---------------------------------------------------------------- tool 1: create_expense

def create_expense(ctx: ToolContext, a: CreateExpenseArgs) -> dict[str, Any]:
    minor = _minor(a.amount, ctx.currency)
    if a.date:
        _not_future(ctx, a.date)
    data: dict[str, Any] = {"type": "expense", "amount_minor": minor, "currency": ctx.currency,
                            "status": "completed", "source": "ai_agent"}
    for k, v in (("title", clean_text(a.title, max_len=120)), ("merchant", clean_text(a.merchant, max_len=120)),
                 ("notes", clean_text(a.notes, max_len=2000, multiline=True))):
        if v:
            data[k] = v
    if a.category:
        data["category_id"] = _resolve_category(ctx, a.category, "expense")["_id"]
    if a.account:
        data["account_id"] = _resolve_account(ctx, a.account)["_id"]
    if a.date and a.date != ctx.today:
        data["occurred_at"] = _midday_utc(a.date, ctx.tz)
    # Same idempotency rules as the app: the fingerprint is taken before "now" is filled in, and the
    # key is derived from the chat request, so a retried request returns the same saved entry.
    fp = ledger.fingerprint(dict(data))
    data.setdefault("occurred_at", utcnow())
    ctx.create_seq += 1
    doc, replayed = ledger.create(ctx.auth.user_id, data, idempotency_key=f"ai:{ctx.turn_key}:{ctx.create_seq}",
                                  actor=ai_actor(ctx.auth), fp=fp)
    card = _cards(ctx, [doc])[0]
    dups = duplicates.find(ctx.auth.user_id, doc, exclude_id=doc["_id"])
    dup_cards = _cards(ctx, [d["transaction"] for d in dups])
    ctx.actions.append({"type": "transaction_created", "transaction": card, "idempotent_replay": replayed,
                        "possible_duplicates": dup_cards})
    return {"status": "saved", "transaction": _brief(card), "idempotent_replay": replayed,
            "possible_duplicates": [_brief(c) for c in dup_cards]}


# ---------------------------------------------------------------- tool 2: search_transactions

def _base_filter(ctx: ToolContext) -> dict[str, Any]:
    return {"types": None, "category_ids": None, "account_ids": None, "payment_method_ids": None, "currency": None,
            "statuses": None, "merchant_key": None, "tag": None, "from_utc": None, "to_utc": None, "q": None,
            "min_minor": None, "max_minor": None}


def search_transactions(ctx: ToolContext, a: SearchArgs) -> dict[str, Any]:
    f = _base_filter(ctx)
    if a.type:
        f["types"] = [a.type]
    if a.category:
        f["category_ids"] = [_resolve_category(ctx, a.category, None)["_id"]]
    if a.query:
        f["q"] = a.query
    if a.date_from:
        f["from_utc"] = local_day_start_utc(a.date_from, ctx.tz)
    if a.date_to:
        f["to_utc"] = local_day_end_exclusive_utc(a.date_to, ctx.tz)
    if a.min_amount:
        f["min_minor"] = _minor(a.min_amount, ctx.currency, "min_amount")
    if a.max_amount:
        f["max_minor"] = _minor(a.max_amount, ctx.currency, "max_amount")
    rows, more = search.search(ctx.auth.user_id, f, _SORTS[a.sort], a.limit, None)
    cards = _cards(ctx, rows)
    ctx.actions.append({"type": "transactions_found", "items": cards, "has_more": bool(more)})
    return {"status": "ok", "count": len(cards), "has_more": bool(more), "transactions": [_brief(c) for c in cards]}


# ---------------------------------------------------------------- shared: find the one transaction meant

def _resolve_target(ctx: ToolContext, t: _Target) -> dict[str, Any] | list[dict[str, Any]] | None:
    """One document, a list of candidates (ambiguous), or None (nothing matches). Never guesses."""
    if t.transaction_id:
        return ledger.get_owned(ctx.auth.user_id, t.transaction_id)  # NotFound for other users' ids
    if not any([t.match_text, t.match_date, t.match_amount, t.match_category, t.latest]):
        raise ToolError("Say which transaction: pass transaction_id from an earlier result, or match details "
                        "(match_text, match_date, match_amount, match_category), or latest=true.",
                        code="target_required")
    f = _base_filter(ctx)
    f["types"] = [t.match_type]
    if t.match_text:
        f["q"] = t.match_text
    if t.match_date:
        f["from_utc"] = local_day_start_utc(t.match_date, ctx.tz)
        f["to_utc"] = local_day_end_exclusive_utc(t.match_date, ctx.tz)
    if t.match_amount:
        m = _minor(t.match_amount, ctx.currency, "match_amount")
        f["min_minor"] = f["max_minor"] = m
    if t.match_category:
        f["category_ids"] = [_resolve_category(ctx, t.match_category, t.match_type)["_id"]]
    rows, _ = search.search(ctx.auth.user_id, f, "date_desc", 1 if t.latest else MAX_CANDIDATES + 1, None)
    if not rows:
        return None
    if t.latest or len(rows) == 1:
        return rows[0]
    return rows[:MAX_CANDIDATES]


def _ambiguous(ctx: ToolContext, purpose: str, rows: list[dict[str, Any]]) -> dict[str, Any]:
    cards = _cards(ctx, rows)
    ctx.actions.append({"type": "choose_transaction", "purpose": purpose, "items": cards})
    return {"status": "ambiguous", "message": "Several transactions match. Nothing was changed. Ask the user "
            "which one they mean (they can also tap one).", "candidates": [_brief(c) for c in cards]}


_NOT_FOUND = {"status": "not_found", "message": "No matching transaction was found. Nothing was changed."}


# ---------------------------------------------------------------- tool 3: update_transaction

def update_transaction(ctx: ToolContext, a: UpdateArgs) -> dict[str, Any]:
    target = _resolve_target(ctx, a)
    if target is None:
        return _NOT_FOUND
    if isinstance(target, list):
        return _ambiguous(ctx, "update", target)
    doc = target
    if doc["type"] not in ("expense", "income"):
        raise ToolError("Only expenses and income can be changed from the chat. Edit transfers and refunds "
                        "from the transaction's screen in the app.", code="unsupported_type")
    version = a.expected_version or doc["version"]
    patch: dict[str, Any] = {}
    if a.new_amount is not None:
        patch["amount_minor"] = _minor(a.new_amount, doc["currency"], "new_amount")
    if a.new_title is not None:
        patch["title"] = clean_text(a.new_title, max_len=120)
    if a.new_merchant is not None:
        patch["merchant"] = clean_text(a.new_merchant, max_len=120)
    if a.new_notes is not None:
        patch["notes"] = clean_text(a.new_notes, max_len=2000, multiline=True)
    if a.new_category is not None:
        patch["category_id"] = _resolve_category(ctx, a.new_category, doc["type"])["_id"]
    if a.new_date is not None:
        _not_future(ctx, a.new_date)
        patch["occurred_at"] = _midday_utc(a.new_date, ctx.tz)
    before = _cards(ctx, [doc])[0]
    updated = ledger.update(ctx.auth, doc["_id"], patch, version, actor=ai_actor(ctx.auth))
    card = _cards(ctx, [updated])[0]
    ctx.actions.append({"type": "transaction_updated", "transaction": card, "previous": before,
                        "changed_fields": sorted(patch)})
    return {"status": "updated", "transaction": _brief(card), "previous": _brief(before),
            "changed_fields": sorted(patch)}


# ---------------------------------------------------------------- tool 4: delete_transaction (proposal only)

def delete_transaction(ctx: ToolContext, a: DeleteArgs) -> dict[str, Any]:
    from app.ai import store  # local import: store imports this module's actor helper

    target = _resolve_target(ctx, a)
    if target is None:
        return _NOT_FOUND
    if isinstance(target, list):
        return _ambiguous(ctx, "delete", target)
    doc = target
    if doc["type"] == "expense" and doc.get("refunded_minor", 0) > 0:
        raise ToolError("This expense has linked refunds, so it can only be deleted from its screen in the app "
                        "(where the refunds are shown).", code="has_linked_refunds")
    card = _cards(ctx, [doc])[0]
    action_id, ttl = store.create_pending_delete(ctx.auth.user_id, ctx.conversation_id, doc["_id"], doc["version"])
    ctx.actions.append({"type": "confirm_delete", "action_id": action_id, "transaction": card,
                        "expires_in_seconds": ttl})
    return {"status": "awaiting_user_confirmation", "transaction": _brief(card),
            "message": "Nothing has been deleted. The user must tap Delete on the confirmation card in the app."}


# ---------------------------------------------------------------- tool 5: get_spending_summary

_LABELS = {"today": "Today", "yesterday": "Yesterday", "this_week": "This week", "last_week": "Last week",
           "this_month": "This month", "last_month": "Last month", "this_year": "This year",
           "last_30_days": "Last 30 days", "custom": "Selected dates"}


def _month_start(d: Date) -> Date:
    return d.replace(day=1)


def _prev_month_start(d: Date) -> Date:
    return (_month_start(d) - timedelta(days=1)).replace(day=1)


def _month_end(d: Date) -> Date:
    nxt = (d.replace(day=28) + timedelta(days=4)).replace(day=1)
    return nxt - timedelta(days=1)


def period_bounds(period: str, today: Date, date_from: Date | None = None, date_to: Date | None = None
                  ) -> tuple[Date, Date, Date, Date]:
    """(start, end, previous_start, previous_end), all inclusive local dates. Pure, unit-tested."""
    if period == "today":
        return today, today, today - timedelta(days=1), today - timedelta(days=1)
    if period == "yesterday":
        y = today - timedelta(days=1)
        return y, y, y - timedelta(days=1), y - timedelta(days=1)
    if period == "this_week":
        s = today - timedelta(days=today.weekday())
        return s, today, s - timedelta(days=7), today - timedelta(days=7)
    if period == "last_week":
        s = today - timedelta(days=today.weekday() + 7)
        return s, s + timedelta(days=6), s - timedelta(days=7), s - timedelta(days=1)
    if period == "this_month":
        s = _month_start(today)
        ps = _prev_month_start(today)
        pe = min(ps.replace(day=min(today.day, _month_end(ps).day)), _month_end(ps))
        return s, today, ps, pe  # month-to-date vs the same days last month
    if period == "last_month":
        s = _prev_month_start(today)
        e = _month_end(s)
        ps = _prev_month_start(s)
        return s, e, ps, _month_end(ps)
    if period == "this_year":
        s = today.replace(month=1, day=1)
        ps = s.replace(year=s.year - 1)
        pe = today.replace(year=today.year - 1, day=28) if (today.month, today.day) == (2, 29) \
            else today.replace(year=today.year - 1)
        return s, today, ps, pe
    if period == "last_30_days":
        s = today - timedelta(days=29)
        return s, today, s - timedelta(days=30), s - timedelta(days=1)
    if period == "custom" and date_from and date_to:
        n = (date_to - date_from).days + 1
        return date_from, date_to, date_from - timedelta(days=n), date_from - timedelta(days=1)
    raise ToolError(f"Unknown period '{period}'.", code="invalid_period")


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


def _pct(change: int, previous: int) -> str | None:
    if previous == 0:
        return None
    return str((Decimal(change) * 100 / Decimal(previous)).quantize(Decimal("0.1"), rounding=ROUND_HALF_EVEN))


def get_spending_summary(ctx: ToolContext, a: SummaryArgs) -> dict[str, Any]:
    uid, cur, tz = ctx.auth.user_id, ctx.currency, ctx.tz
    start, end, pstart, pend = period_bounds(a.period, ctx.today, a.date_from, a.date_to)
    s_utc, e_utc = local_day_start_utc(start, tz), local_day_end_exclusive_utc(end, tz)
    totals = summary.totals(uid, cur, s_utc, e_utc)
    by_cat = category_breakdown(uid, cur, s_utc, e_utc)
    names = categories.names_by_id(uid, {c for c in by_cat if c})

    def cat_name(cid: str | None) -> str:
        return names[cid]["name"] if cid and cid in names else "Uncategorised"

    breakdown = sorted(((cat_name(c), v) for c, v in by_cat.items() if v != 0), key=lambda kv: (-kv[1], kv[0]))
    action: dict[str, Any] = {
        "type": "spending_summary", "label": _LABELS[a.period], "date_from": start.isoformat(),
        "date_to": end.isoformat(), "currency": cur,
        "net_spending_minor": totals["net_spending_minor"], "expense_total_minor": totals["expense_total_minor"],
        "refund_total_minor": totals["refund_total_minor"], "income_total_minor": totals["income_total_minor"],
        "net_cash_flow_minor": totals["net_cash_flow_minor"], "transaction_count": totals["transaction_count"],
        "by_category": [{"name": n, "net_spending_minor": v} for n, v in breakdown[:8]],
        "category": None, "comparison": None, "biggest_expenses": [],
    }
    result: dict[str, Any] = {
        "period": _LABELS[a.period], "date_from": start.isoformat(), "date_to": end.isoformat(), "currency": cur,
        "spent": _fmt(totals["net_spending_minor"], cur),
        "expenses_before_refunds": _fmt(totals["expense_total_minor"], cur),
        "refunds": _fmt(totals["refund_total_minor"], cur),
        "income": _fmt(totals["income_total_minor"], cur),
        "net_cash_flow": _fmt(totals["net_cash_flow_minor"], cur),
        "transaction_count": totals["transaction_count"],
        "by_category": [{"category": n, "spent": _fmt(v, cur)} for n, v in breakdown[:8]],
        "definitions": f"spent = expenses minus refunds; transfers and pending entries are excluded; only {cur} "
                       "entries are counted. net_cash_flow = income minus spent (not a bank balance).",
    }
    cat_id = None
    if a.category:
        cat = _resolve_category(ctx, a.category, "expense")
        cat_id = cat["_id"]
        spent = by_cat.get(cat_id, 0)
        action["category"] = {"name": cat["name"], "net_spending_minor": spent}
        result["category"] = {"name": cat["name"], "spent": _fmt(spent, cur)}
    if a.compare_with_previous:
        ps_utc, pe_utc = local_day_start_utc(pstart, tz), local_day_end_exclusive_utc(pend, tz)
        if cat_id:
            prev = category_breakdown(uid, cur, ps_utc, pe_utc).get(cat_id, 0)
            now = by_cat.get(cat_id, 0)
        else:
            prev = summary.totals(uid, cur, ps_utc, pe_utc)["net_spending_minor"]
            now = totals["net_spending_minor"]
        change = now - prev
        action["comparison"] = {"date_from": pstart.isoformat(), "date_to": pend.isoformat(),
                                "net_spending_minor": prev, "change_minor": change, "change_percent": _pct(change, prev)}
        result["comparison"] = {"previous_from": pstart.isoformat(), "previous_to": pend.isoformat(),
                                "previous_spent": _fmt(prev, cur), "change": _fmt(change, cur),
                                "change_percent": _pct(change, prev),
                                "direction": "more" if change > 0 else "less" if change < 0 else "same"}
    if a.top_expenses:
        f = _base_filter(ctx)
        f.update(types=["expense"], currency=cur, statuses=["completed"], from_utc=s_utc, to_utc=e_utc)
        if cat_id:
            f["category_ids"] = [cat_id]
        rows, _ = search.search(uid, f, "amount_desc", a.top_expenses, None)
        cards = _cards(ctx, rows)
        action["biggest_expenses"] = cards
        result["biggest_expenses"] = [_brief(c) for c in cards]
    ctx.actions.append(action)
    return result


# ---------------------------------------------------------------- registry, schemas, executor

_DATE_HELP = "Local date YYYY-MM-DD"
_TARGET_PROPS: dict[str, Any] = {
    "transaction_id": {"type": "string", "description": "Id from an earlier tool result (preferred when known)"},
    "match_text": {"type": "string", "description": "Words in the title/merchant/notes, e.g. 'lunch'"},
    "match_date": {"type": "string", "description": _DATE_HELP},
    "match_amount": {"type": "string", "description": "Exact amount, e.g. \"350\""},
    "match_category": {"type": "string", "description": "Category name"},
    "match_type": {"type": "string", "enum": ["expense", "income"], "description": "Default expense"},
    "latest": {"type": "boolean", "description": "Pick the most recent match (for 'my last expense')"},
}

TOOL_DEFINITIONS: list[dict[str, Any]] = [
    {
        "name": "create_expense",
        "description": "Save ONE expense the user says they made. Call once per expense (several calls for "
                       "several expenses). Only call when the amount is known; otherwise ask the user. The "
                       "saved entry is returned - report only what it says.",
        "input_schema": {"type": "object", "additionalProperties": False, "required": ["amount"], "properties": {
            "amount": {"type": "string", "description": "Amount in the user's currency, e.g. \"500\" or \"250.50\""},
            "category": {"type": "string", "description": "One of the user's expense category names"},
            "title": {"type": "string", "description": "Short description, e.g. 'Groceries' or 'Lunch'"},
            "merchant": {"type": "string", "description": "Shop or payee, if mentioned"},
            "date": {"type": "string", "description": _DATE_HELP + "; omit for today"},
            "account": {"type": "string", "description": "Account name, only if the user names one"},
            "notes": {"type": "string"},
        }},
    },
    {
        "name": "search_transactions",
        "description": "Find the user's transactions. Returns at most `limit` entries (newest first by default).",
        "input_schema": {"type": "object", "additionalProperties": False, "properties": {
            "query": {"type": "string", "description": "Words in the title/merchant/notes"},
            "type": {"type": "string", "enum": ["expense", "income", "refund", "transfer"]},
            "category": {"type": "string", "description": "Category name"},
            "date_from": {"type": "string", "description": _DATE_HELP},
            "date_to": {"type": "string", "description": _DATE_HELP},
            "min_amount": {"type": "string"}, "max_amount": {"type": "string"},
            "sort": {"type": "string", "enum": ["newest", "oldest", "largest", "smallest"]},
            "limit": {"type": "integer", "minimum": 1, "maximum": MAX_SEARCH_RESULTS},
        }},
    },
    {
        "name": "update_transaction",
        "description": "Change ONE expense or income. Identify it by transaction_id from an earlier result, or by "
                       "match details. If several match, nothing changes and the candidates come back: ask the "
                       "user which one. Pass expected_version when you have it.",
        "input_schema": {"type": "object", "additionalProperties": False, "properties": {
            **_TARGET_PROPS,
            "expected_version": {"type": "integer", "description": "The version from the earlier result"},
            "new_amount": {"type": "string"}, "new_title": {"type": "string"},
            "new_category": {"type": "string"}, "new_merchant": {"type": "string"},
            "new_date": {"type": "string", "description": _DATE_HELP}, "new_notes": {"type": "string"},
        }},
    },
    {
        "name": "delete_transaction",
        "description": "PROPOSE deleting ONE transaction. This never deletes anything: it shows the user a "
                       "confirmation card, and only their tap on Delete removes it. If several match, ask which.",
        "input_schema": {"type": "object", "additionalProperties": False, "properties": dict(_TARGET_PROPS)},
    },
    {
        "name": "get_spending_summary",
        "description": "Exact totals computed by the database: spending (expenses minus refunds), income, "
                       "per-category spending, optional comparison with the previous period, and the biggest "
                       "expenses. Always use this for any total - never add amounts up yourself.",
        "input_schema": {"type": "object", "additionalProperties": False, "properties": {
            "period": {"type": "string", "enum": list(_LABELS)},
            "date_from": {"type": "string", "description": _DATE_HELP + " (period custom only)"},
            "date_to": {"type": "string", "description": _DATE_HELP + " (period custom only)"},
            "category": {"type": "string", "description": "Expense category name to report on"},
            "compare_with_previous": {"type": "boolean"},
            "top_expenses": {"type": "integer", "minimum": 0, "maximum": MAX_SEARCH_RESULTS},
        }},
    },
]

ToolFn = Callable[[ToolContext, Any], dict[str, Any]]
REGISTRY: dict[str, tuple[type[_Args], ToolFn]] = {
    "create_expense": (CreateExpenseArgs, create_expense),
    "search_transactions": (SearchArgs, search_transactions),
    "update_transaction": (UpdateArgs, update_transaction),
    "delete_transaction": (DeleteArgs, delete_transaction),
    "get_spending_summary": (SummaryArgs, get_spending_summary),
}
WRITE_ACTIONS = {"transaction_created", "transaction_updated"}


def _err(code: str, message: str, details: Any = None) -> ToolOutput:
    body: dict[str, Any] = {"error": code, "message": message}
    if details:
        body["details"] = details
    return ToolOutput(json.dumps(body), is_error=True)


def execute(ctx: ToolContext, name: str, raw_input: Any) -> ToolOutput:
    """Validate and run one tool call. Never raises: every failure becomes an error result the model
    must relay, and nothing is reported as done unless the ledger service returned it."""
    spec = REGISTRY.get(name)
    if spec is None:
        log_event("ai.tool_unknown", level=logging.WARNING, tool=name[:60])
        return _err("unknown_tool", f"There is no tool called {name!r}.")
    model, fn = spec
    try:
        args = model.model_validate(raw_input if isinstance(raw_input, dict) else {})
    except ValidationError as e:
        problems = [f"{'.'.join(str(p) for p in err['loc']) or 'input'}: {err['msg']}" for err in e.errors()]
        log_event("ai.tool_invalid_arguments", level=logging.WARNING, tool=name, problems=len(problems))
        return _err("invalid_arguments", "The tool call was rejected; nothing was changed.", problems)
    try:
        result = fn(ctx, args)
    except ToolError as e:
        log_event("ai.tool_rejected", tool=name, code=e.code)
        return _err(e.code, e.message)
    except PreconditionFailed:
        log_event("ai.tool_version_conflict", tool=name)
        return _err("version_conflict", "That transaction was changed elsewhere since it was read, so nothing "
                    "was changed. Search for it again before retrying.")
    except NotFound:
        return _err("not_found", "No such transaction was found for this user. Nothing was changed.")
    except AppError as e:
        log_event("ai.tool_failed", tool=name, code=e.code)
        return _err(e.code, e.message, e.details if isinstance(e.details, dict) else None)
    except PyMongoError as e:
        log_event("ai.tool_db_error", level=logging.ERROR, tool=name, exc_type=type(e).__name__)
        return _err("database_error", "The database operation failed. Nothing was saved; tell the user to try again.")
    except Exception:  # a bug must still surface as a failure, never as success
        logging.getLogger("expense_tracker").exception("ai.tool_crashed", extra={"fields": {"tool": name}})
        return _err("internal_error", "The operation failed unexpectedly. Nothing should be assumed saved.")
    log_event("ai.tool_executed", tool=name, user_id=ctx.auth.user_id, status=result.get("status"))
    return ToolOutput(json.dumps(result, default=str), is_error=False)
