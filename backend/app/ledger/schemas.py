"""Request/response contracts for the ledger API."""

from __future__ import annotations

import re
from datetime import date, datetime
from typing import Any, Literal

from pydantic import AwareDatetime, Field, field_validator, model_validator

from app.core.api import ResponseModel, StrictModel
from app.core.money import MoneyError, validate_currency
from app.core.util import clean_text

TxnType = Literal["expense", "income", "refund", "transfer"]
Status = Literal["completed", "pending"]
ClientSource = Literal["manual", "offline_draft"]
_TAG = re.compile(r"^[\w\- ]{1,30}$", re.UNICODE)
_COLOR = re.compile(r"^#[0-9A-Fa-f]{6}$")
_ICON = re.compile(r"^[a-z0-9-]{1,32}$")
_AMOUNT_HELP = 'Decimal string in major units, e.g. "250.50". JSON numbers are rejected.'

NULLABLE_TXN_FIELDS = {"title", "category_id", "merchant", "description", "payment_method_id", "account_id",
                       "counter_account_id", "refund_of_id", "notes", "attachment_ref"}


def _cur(v: str | None) -> str | None:
    if v is None:
        return None
    try:
        return validate_currency(v)
    except MoneyError as e:
        raise ValueError(str(e)) from e


def _tags(v: list[str] | None) -> list[str] | None:
    if v is None:
        return None
    out: list[str] = []
    for t in v:
        c = clean_text(t, max_len=30)
        if not c or not _TAG.match(c):
            raise ValueError("Tags may contain letters, digits, spaces, '-' and '_' (max 30 chars).")
        if c.casefold() not in (x.casefold() for x in out):
            out.append(c)
    return out


class _TxnText(StrictModel):
    title: str | None = Field(default=None, max_length=120)
    merchant: str | None = Field(default=None, max_length=120)
    description: str | None = Field(default=None, max_length=1000)
    notes: str | None = Field(default=None, max_length=2000)
    tags: list[str] | None = Field(default=None, max_length=20)
    attachment_ref: str | None = Field(default=None, max_length=200, description="Opaque reference (future module)")

    @field_validator("title", "merchant")
    @classmethod
    def _short(cls, v: str | None) -> str | None:
        return clean_text(v, max_len=120)

    @field_validator("description", "notes")
    @classmethod
    def _long(cls, v: str | None) -> str | None:
        return clean_text(v, max_len=2000, multiline=True)

    @field_validator("tags")
    @classmethod
    def _t(cls, v: list[str] | None) -> list[str] | None:
        return _tags(v)


class TransactionCreate(_TxnText):
    type: TxnType
    amount: str = Field(min_length=1, max_length=24, description=_AMOUNT_HELP)
    currency: str | None = Field(default=None, description="Defaults to your preferred currency")
    occurred_at: AwareDatetime | None = Field(default=None, description="ISO-8601 with offset; defaults to now")
    category_id: str | None = Field(default=None, max_length=64)
    payment_method_id: str | None = Field(default=None, max_length=64)
    account_id: str | None = Field(default=None, max_length=64)
    counter_account_id: str | None = Field(default=None, max_length=64)
    refund_of_id: str | None = Field(default=None, max_length=64)
    status: Status = "completed"
    source: ClientSource = "manual"

    _c = field_validator("currency")(classmethod(lambda cls, v: _cur(v)))  # type: ignore[arg-type]


class TransferCreate(StrictModel):
    amount: str = Field(min_length=1, max_length=24, description=_AMOUNT_HELP)
    currency: str | None = None
    from_account_id: str = Field(max_length=64)
    to_account_id: str = Field(max_length=64)
    occurred_at: AwareDatetime | None = None
    title: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)
    payment_method_id: str | None = Field(default=None, max_length=64)
    tags: list[str] | None = Field(default=None, max_length=20)
    source: ClientSource = "manual"

    _c = field_validator("currency")(classmethod(lambda cls, v: _cur(v)))  # type: ignore[arg-type]
    _t = field_validator("tags")(classmethod(lambda cls, v: _tags(v)))  # type: ignore[arg-type]


class RefundCreate(_TxnText):
    amount: str = Field(min_length=1, max_length=24, description=_AMOUNT_HELP)
    currency: str | None = Field(default=None, description="Defaults to the original expense's currency")
    refund_of_id: str | None = Field(default=None, max_length=64, description="Original expense, if known")
    occurred_at: AwareDatetime | None = None
    category_id: str | None = Field(default=None, max_length=64)
    account_id: str | None = Field(default=None, max_length=64)
    payment_method_id: str | None = Field(default=None, max_length=64)
    source: ClientSource = "manual"

    _c = field_validator("currency")(classmethod(lambda cls, v: _cur(v)))  # type: ignore[arg-type]


class TransactionPatch(_TxnText):
    version: int = Field(ge=1, description="The version you last read (optimistic concurrency)")
    type: Literal["expense", "income"] | None = None
    amount: str | None = Field(default=None, min_length=1, max_length=24, description=_AMOUNT_HELP)
    currency: str | None = None
    occurred_at: AwareDatetime | None = None
    category_id: str | None = Field(default=None, max_length=64)
    payment_method_id: str | None = Field(default=None, max_length=64)
    account_id: str | None = Field(default=None, max_length=64)
    counter_account_id: str | None = Field(default=None, max_length=64)
    refund_of_id: str | None = Field(default=None, max_length=64)
    status: Status | None = None

    _c = field_validator("currency")(classmethod(lambda cls, v: _cur(v)))  # type: ignore[arg-type]


class TransferPatch(StrictModel):
    version: int = Field(ge=1)
    amount: str | None = Field(default=None, min_length=1, max_length=24)
    currency: str | None = None
    from_account_id: str | None = Field(default=None, max_length=64)
    to_account_id: str | None = Field(default=None, max_length=64)
    occurred_at: AwareDatetime | None = None
    title: str | None = Field(default=None, max_length=120)
    notes: str | None = Field(default=None, max_length=2000)
    payment_method_id: str | None = Field(default=None, max_length=64)
    tags: list[str] | None = Field(default=None, max_length=20)

    _c = field_validator("currency")(classmethod(lambda cls, v: _cur(v)))  # type: ignore[arg-type]
    _t = field_validator("tags")(classmethod(lambda cls, v: _tags(v)))  # type: ignore[arg-type]


class Ref(ResponseModel):
    id: str
    name: str
    kind: str | None = None
    icon: str | None = None
    color: str | None = None
    is_archived: bool | None = None
    is_active: bool | None = None


class TransactionOut(ResponseModel):
    id: str
    type: str
    amount_minor: int
    amount: str
    currency: str
    title: str | None
    display_title: str
    category: Ref | None
    merchant: str | None
    description: str | None
    occurred_at: datetime
    occurred_on_local: date
    payment_method: Ref | None
    account: Ref | None
    counter_account: Ref | None
    refund_of_id: str | None
    refunded_minor: int
    refundable_minor: int
    notes: str | None
    tags: list[str]
    attachment_ref: str | None
    source: str
    status: str
    recurring_id: str | None
    is_deleted: bool
    created_at: datetime
    updated_at: datetime
    version: int


class DuplicateOut(ResponseModel):
    transaction: TransactionOut
    reasons: list[str]
    strength: Literal["high", "medium"]


class TransactionWriteOut(ResponseModel):
    transaction: TransactionOut
    idempotent_replay: bool
    possible_duplicates: list[DuplicateOut]


class TransactionDetailOut(ResponseModel):
    transaction: TransactionOut
    original_expense: TransactionOut | None
    linked_refunds: list[TransactionOut]
    possible_duplicates: list[DuplicateOut]


class TransactionPage(ResponseModel):
    items: list[TransactionOut]
    next_cursor: str | None


class AuditOut(ResponseModel):
    seq: int
    event_type: str
    changed_fields: list[str]
    changes: dict[str, Any]
    actor_type: str
    related_transaction_id: str | None
    created_at: datetime


class SummaryOut(ResponseModel):
    currency: str
    date_from: date | None
    date_to: date | None
    expense_total_minor: int
    refund_total_minor: int
    net_spending_minor: int
    income_total_minor: int
    net_cash_flow_minor: int
    transfer_count: int
    transaction_count: int
    note: str = "Net cash flow is income minus net spending for the period; it is not an account balance."


# ---------------------------------------------------------------- categories / payment methods

class CategoryCreate(StrictModel):
    kind: Literal["expense", "income"]
    name: str = Field(min_length=1, max_length=40)
    icon: str | None = None
    color: str | None = None
    sort_order: int | None = Field(default=None, ge=0, le=10_000)

    @field_validator("name")
    @classmethod
    def _n(cls, v: str) -> str:
        c = clean_text(v, max_len=40)
        if not c:
            raise ValueError("Name is required.")
        return c

    @field_validator("icon")
    @classmethod
    def _i(cls, v: str | None) -> str | None:
        if v is not None and not _ICON.match(v):
            raise ValueError("Invalid icon name.")
        return v

    @field_validator("color")
    @classmethod
    def _col(cls, v: str | None) -> str | None:
        if v is not None and not _COLOR.match(v):
            raise ValueError("Color must look like #1A2B3C.")
        return v.upper() if v else v


class CategoryPatch(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=40)
    icon: str | None = None
    color: str | None = None
    sort_order: int | None = Field(default=None, ge=0, le=10_000)
    version: int | None = Field(default=None, ge=1)

    _n = field_validator("name")(classmethod(lambda cls, v: CategoryCreate._n(v) if v is not None else None))  # type: ignore[arg-type]
    _i = field_validator("icon")(classmethod(lambda cls, v: CategoryCreate._i(v)))  # type: ignore[arg-type]
    _col = field_validator("color")(classmethod(lambda cls, v: CategoryCreate._col(v)))  # type: ignore[arg-type]


class CategoryOut(ResponseModel):
    id: str
    kind: str
    name: str
    icon: str | None
    color: str | None
    sort_order: int
    is_system: bool
    is_archived: bool
    version: int


class PaymentMethodCreate(StrictModel):
    name: str = Field(min_length=1, max_length=40)
    kind: Literal["cash", "upi", "debit_card", "credit_card", "net_banking", "wallet", "cheque", "bank_transfer",
                  "other"]
    account_id: str | None = Field(default=None, max_length=64)

    _n = field_validator("name")(classmethod(lambda cls, v: CategoryCreate._n(v)))  # type: ignore[arg-type]


class PaymentMethodPatch(StrictModel):
    name: str | None = Field(default=None, min_length=1, max_length=40)
    kind: Literal["cash", "upi", "debit_card", "credit_card", "net_banking", "wallet", "cheque", "bank_transfer",
                  "other"] | None = None
    account_id: str | None = Field(default=None, max_length=64)
    version: int | None = Field(default=None, ge=1)

    _n = field_validator("name")(classmethod(lambda cls, v: CategoryCreate._n(v) if v is not None else None))  # type: ignore[arg-type]


class PaymentMethodOut(ResponseModel):
    id: str
    name: str
    kind: str
    account_id: str | None
    is_active: bool
    version: int


# ---------------------------------------------------------------- recurring

Frequency = Literal["daily", "weekly", "monthly", "yearly"]


class RecurringCreate(StrictModel):
    type: Literal["expense", "income"]
    amount: str = Field(min_length=1, max_length=24, description=_AMOUNT_HELP)
    currency: str | None = None
    title: str = Field(min_length=1, max_length=120)
    category_id: str | None = Field(default=None, max_length=64)
    merchant: str | None = Field(default=None, max_length=120)
    account_id: str | None = Field(default=None, max_length=64)
    payment_method_id: str | None = Field(default=None, max_length=64)
    notes: str | None = Field(default=None, max_length=2000)
    tags: list[str] | None = Field(default=None, max_length=20)
    frequency: Frequency
    interval: int = Field(default=1, ge=1, le=365)
    start_date: date
    end_date: date | None = None

    _c = field_validator("currency")(classmethod(lambda cls, v: _cur(v)))  # type: ignore[arg-type]
    _t = field_validator("tags")(classmethod(lambda cls, v: _tags(v)))  # type: ignore[arg-type]

    @field_validator("title", "merchant")
    @classmethod
    def _txt(cls, v: str | None) -> str | None:
        return clean_text(v, max_len=120)

    @model_validator(mode="after")
    def _dates(self) -> RecurringCreate:
        if self.end_date and self.end_date < self.start_date:
            raise ValueError("End date must be on or after the start date.")
        if not self.title:
            raise ValueError("Title is required.")
        return self


class RecurringPatch(StrictModel):
    version: int = Field(ge=1)
    amount: str | None = Field(default=None, min_length=1, max_length=24)
    currency: str | None = None
    title: str | None = Field(default=None, min_length=1, max_length=120)
    category_id: str | None = Field(default=None, max_length=64)
    merchant: str | None = Field(default=None, max_length=120)
    account_id: str | None = Field(default=None, max_length=64)
    payment_method_id: str | None = Field(default=None, max_length=64)
    notes: str | None = Field(default=None, max_length=2000)
    tags: list[str] | None = Field(default=None, max_length=20)
    frequency: Frequency | None = None
    interval: int | None = Field(default=None, ge=1, le=365)
    start_date: date | None = None
    end_date: date | None = None

    _c = field_validator("currency")(classmethod(lambda cls, v: _cur(v)))  # type: ignore[arg-type]
    _t = field_validator("tags")(classmethod(lambda cls, v: _tags(v)))  # type: ignore[arg-type]


class RecurringOut(ResponseModel):
    id: str
    type: str
    amount_minor: int
    amount: str
    currency: str
    title: str | None
    category: Ref | None
    merchant: str | None
    account: Ref | None
    payment_method: Ref | None
    notes: str | None
    tags: list[str]
    frequency: str
    interval: int
    start_date: date
    end_date: date | None
    next_occurrence_date: date | None
    is_due: bool
    last_posted_date: date | None
    is_active: bool
    version: int


class RecordOccurrenceOut(ResponseModel):
    transaction: TransactionOut
    recurring: RecurringOut
