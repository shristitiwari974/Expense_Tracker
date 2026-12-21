"""Budgets HTTP API.

  GET    /budgets?month=YYYY-MM&currency=XXX   every budget's status for one month (one currency)
  POST   /budgets                               create an overall or per-category monthly budget
  PATCH  /budgets/{id}                          change the amount (requires the current version)
  DELETE /budgets/{id}?version=N                remove it

Identity comes only from the bearer token; bodies cannot name a user.
"""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Annotated, Any

from fastapi import APIRouter, Query, Response, status
from pydantic import Field, field_validator

from app.budgets import service
from app.core.api import Auth, ClientIP, ResponseModel, StrictModel
from app.core.errors import ValidationFailed
from app.core.money import MoneyError, to_minor, validate_currency
from app.core.util import local_date, utcnow

router = APIRouter(prefix="/budgets", tags=["budgets"])

_MONTH = re.compile(r"^(\d{4})-(0[1-9]|1[0-2])$")
_AMOUNT_HELP = 'Decimal string in major units, e.g. "5000.00". JSON numbers are rejected.'


class BudgetCategory(ResponseModel):
    id: str
    name: str
    color: str | None
    icon: str | None


class BudgetStatus(ResponseModel):
    id: str
    category: BudgetCategory | None
    amount_minor: int
    amount: str
    currency: str
    spent_minor: int
    remaining_minor: int
    percent_used: str
    status: str
    version: int
    created_at: datetime
    updated_at: datetime


class BudgetOverview(ResponseModel):
    month: str
    currency: str
    date_from: date
    date_to: date
    overall: BudgetStatus | None
    categories: list[BudgetStatus]
    total_spent_minor: int


class BudgetCreate(StrictModel):
    amount: str = Field(min_length=1, max_length=24, description=_AMOUNT_HELP)
    category_id: str | None = Field(default=None, min_length=1, max_length=64,
                                    description="An expense category; omit or null for the overall monthly budget")
    currency: str | None = Field(default=None, description="Defaults to your preferred currency")

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str | None) -> str | None:
        if v is None:
            return None
        try:
            return validate_currency(v)
        except MoneyError as e:
            raise ValueError(str(e)) from e


class BudgetPatch(StrictModel):
    amount: str = Field(min_length=1, max_length=24, description=_AMOUNT_HELP)
    version: int = Field(ge=1)


def _today(auth: Any) -> date:
    return local_date(utcnow(), auth.user["preferences"]["timezone"])


def _minor(amount: str, currency: str) -> int:
    try:
        return to_minor(amount, currency)
    except MoneyError as e:
        raise ValidationFailed(details={"amount": [str(e)]}) from e


def _status(auth: Any, doc: dict[str, Any]) -> BudgetStatus:
    today = _today(auth)
    return BudgetStatus(**service.status_for(auth.user_id, auth.user["preferences"]["timezone"], doc,
                                             today.year, today.month))


@router.get("", response_model=BudgetOverview, summary="Budget status for a month (spent vs limit)")
def list_budgets(auth: Auth,
                 month: Annotated[str | None, Query(max_length=7, description="YYYY-MM; default: this month")] = None,
                 currency: Annotated[str | None, Query(max_length=3)] = None) -> BudgetOverview:
    prefs = auth.user["preferences"]
    try:
        cur = validate_currency(currency) if currency else prefs["currency"]
    except MoneyError as e:
        raise ValidationFailed(details={"currency": [str(e)]}) from e
    if month is None:
        today = _today(auth)
        year, mon = today.year, today.month
    else:
        m = _MONTH.fullmatch(month)
        if not m or not 2000 <= int(m.group(1)) <= 2100:
            raise ValidationFailed(details={"month": ["Use the format YYYY-MM, e.g. 2026-12."]})
        year, mon = int(m.group(1)), int(m.group(2))
    return BudgetOverview(**service.overview(auth.user_id, prefs["timezone"], cur, year, mon))


@router.post("", response_model=BudgetStatus, status_code=status.HTTP_201_CREATED,
             summary="Create a monthly budget (overall, or for one expense category)")
def create_budget(body: BudgetCreate, auth: Auth, ip: ClientIP) -> BudgetStatus:
    cur = body.currency or auth.user["preferences"]["currency"]
    doc = service.create(auth, category_id=body.category_id, currency=cur, amount_minor=_minor(body.amount, cur),
                         ip=ip)
    return _status(auth, doc)


@router.patch("/{budget_id}", response_model=BudgetStatus, summary="Change a budget's amount")
def patch_budget(budget_id: str, body: BudgetPatch, auth: Auth, ip: ClientIP) -> BudgetStatus:
    existing = service.get_owned(auth.user_id, budget_id)
    doc = service.update(auth, budget_id, amount_minor=_minor(body.amount, existing["currency"]),
                         version=body.version, ip=ip)
    return _status(auth, doc)


@router.delete("/{budget_id}", status_code=status.HTTP_204_NO_CONTENT, response_class=Response,
               summary="Delete a budget (requires the current version)")
def delete_budget(budget_id: str, auth: Auth, ip: ClientIP, version: Annotated[int, Query(ge=1)]) -> Response:
    service.delete(auth, budget_id, version=version, ip=ip)
    return Response(status_code=status.HTTP_204_NO_CONTENT)
