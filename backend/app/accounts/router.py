"""/accounts endpoints - personal tracking accounts."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter, Query, status
from pydantic import Field, field_validator

from app.accounts import service
from app.core.api import Auth, ClientIP, ResponseModel, StrictModel
from app.core.money import MoneyError, validate_currency
from app.core.util import clean_text

router = APIRouter(prefix="/accounts", tags=["accounts"])

AccountType = Literal["cash", "savings_bank", "current_account", "credit_card", "debit_card", "digital_wallet",
                      "upi", "custom"]
_COLOR = re.compile(r"^#[0-9A-Fa-f]{6}$")
_ICON = re.compile(r"^[a-z0-9-]{1,32}$")


class _AccountFields(StrictModel):
    custom_type_label: str | None = Field(default=None, max_length=40)
    institution_name: str | None = Field(default=None, max_length=60)
    last4: str | None = Field(default=None, pattern=r"^[0-9]{4}$")
    color: str | None = None
    icon: str | None = None
    notes: str | None = Field(default=None, max_length=500)
    sort_order: int | None = Field(default=None, ge=0, le=10_000)
    is_default: bool | None = None

    @field_validator("custom_type_label", "institution_name")
    @classmethod
    def _short(cls, v: str | None) -> str | None:
        return clean_text(v, max_len=60)

    @field_validator("notes")
    @classmethod
    def _notes(cls, v: str | None) -> str | None:
        return clean_text(v, max_len=500, multiline=True)

    @field_validator("color")
    @classmethod
    def _color(cls, v: str | None) -> str | None:
        if v is not None and not _COLOR.match(v):
            raise ValueError("Color must look like #1A2B3C.")
        return v.upper() if v else v

    @field_validator("icon")
    @classmethod
    def _icon(cls, v: str | None) -> str | None:
        if v is not None and not _ICON.match(v):
            raise ValueError("Invalid icon name.")
        return v


def _name(v: str | None) -> str | None:
    if v is None:
        return None
    cleaned = clean_text(v, max_len=60)
    if not cleaned:
        raise ValueError("Name is required.")
    return cleaned


def _currency(v: str | None) -> str | None:
    if v is None:
        return None
    try:
        return validate_currency(v)
    except MoneyError as e:
        raise ValueError(str(e)) from e


class AccountCreate(_AccountFields):
    name: str = Field(min_length=1, max_length=60)
    type: AccountType
    currency: str | None = None

    @field_validator("name")
    @classmethod
    def _n(cls, v: str | None) -> str | None:
        return _name(v)

    @field_validator("currency")
    @classmethod
    def _c(cls, v: str | None) -> str | None:
        return _currency(v)


class AccountPatch(_AccountFields):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    type: AccountType | None = None
    currency: str | None = None
    version: int | None = Field(default=None, ge=1, description="Optional optimistic-concurrency check")

    @field_validator("name")
    @classmethod
    def _n(cls, v: str | None) -> str | None:
        return _name(v)

    @field_validator("currency")
    @classmethod
    def _c(cls, v: str | None) -> str | None:
        return _currency(v)


class AccountOut(ResponseModel):
    id: str
    name: str
    type: str
    custom_type_label: str | None
    currency: str
    institution_name: str | None
    last4: str | None
    color: str | None
    icon: str | None
    notes: str | None
    sort_order: int
    is_active: bool
    is_default: bool
    created_at: datetime
    updated_at: datetime
    version: int


def out(d: dict[str, Any]) -> AccountOut:
    return AccountOut(id=d["_id"], name=d["name"], type=d["type"], custom_type_label=d.get("custom_type_label"),
                      currency=d["currency"], institution_name=d.get("institution_name"), last4=d.get("last4"),
                      color=d.get("color"), icon=d.get("icon"), notes=d.get("notes"),
                      sort_order=d.get("sort_order", 0), is_active=d["is_active"], is_default=d["is_default"],
                      created_at=d["created_at"], updated_at=d["updated_at"], version=d["version"])


@router.post("", status_code=status.HTTP_201_CREATED, response_model=AccountOut)
def create_account(body: AccountCreate, auth: Auth, ip: ClientIP) -> AccountOut:
    data = body.model_dump(exclude_none=True)
    return out(service.create(auth, data, ip))


@router.get("", response_model=list[AccountOut])
def list_accounts(auth: Auth, include_inactive: bool = Query(default=True)) -> list[AccountOut]:
    return [out(d) for d in service.list_accounts(auth.user_id, include_inactive)]


@router.get("/{account_id}", response_model=AccountOut)
def get_account(account_id: str, auth: Auth) -> AccountOut:
    return out(service.get_owned(auth.user_id, account_id))


@router.patch("/{account_id}", response_model=AccountOut)
def patch_account(account_id: str, body: AccountPatch, auth: Auth, ip: ClientIP) -> AccountOut:
    data = body.model_dump(exclude_unset=True)
    # Explicit nulls clear optional text fields; required fields can't be nulled.
    for required in ("name", "type", "currency", "sort_order", "is_default", "version"):
        if required in data and data[required] is None:
            data.pop(required)
    return out(service.update(auth, account_id, data, ip))


@router.post("/{account_id}/deactivate", response_model=AccountOut)
def deactivate(account_id: str, auth: Auth, ip: ClientIP) -> AccountOut:
    return out(service.set_active(auth, account_id, False, ip))


@router.post("/{account_id}/reactivate", response_model=AccountOut)
def reactivate(account_id: str, auth: Auth, ip: ClientIP) -> AccountOut:
    return out(service.set_active(auth, account_id, True, ip))
