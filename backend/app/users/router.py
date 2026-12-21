"""/users/me endpoints: profile, preferences, privacy (export, deletion)."""

from __future__ import annotations

from datetime import datetime
from typing import Any, Literal

from fastapi import APIRouter
from fastapi.responses import StreamingResponse
from pydantic import Field, field_validator, model_validator

from app.core.api import Auth, ClientIP, ResponseModel, StrictModel
from app.core.money import MoneyError, validate_currency
from app.core.util import clean_text, valid_timezone
from app.users import preferences as P
from app.users import service

router = APIRouter(prefix="/users/me", tags=["users"])


# ---------------------------------------------------------------- schemas

class ProfileOut(ResponseModel):
    id: str
    email: str
    email_verified: bool
    status: str
    display_name: str
    full_name: str | None
    onboarding_completed: bool
    created_at: datetime


class ProfilePatch(StrictModel):
    display_name: str | None = Field(default=None, max_length=60)
    full_name: str | None = Field(default=None, max_length=120)
    onboarding_completed: Literal[True] | None = None

    @field_validator("display_name")
    @classmethod
    def _dn(cls, v: str | None) -> str | None:
        if v is None:
            return None
        cleaned = clean_text(v, max_len=60)
        if not cleaned:
            raise ValueError("Display name cannot be empty.")
        return cleaned

    @field_validator("full_name")
    @classmethod
    def _fn(cls, v: str | None) -> str | None:
        return clean_text(v, max_len=120)


class NotificationPrefs(StrictModel):
    security_alerts_email: Literal[True] | None = None  # cannot be disabled
    product_updates_email: bool | None = None
    weekly_summary_email: bool | None = None
    push_reminders: bool | None = None


class PrivacyPrefs(StrictModel):
    analytics_opt_in: bool | None = None
    ai_personalization_opt_in: bool | None = None
    hide_amounts_on_home: bool | None = None


class PreferencesPatch(StrictModel):
    currency: str | None = None
    ui_language: Literal[P.UI_LANGUAGES] | None = None  # type: ignore[valid-type]
    input_languages: list[Literal[P.INPUT_LANGUAGES]] | None = Field(default=None, min_length=1, max_length=3)  # type: ignore[valid-type]
    timezone: str | None = None
    date_format: Literal[P.DATE_FORMATS] | None = None  # type: ignore[valid-type]
    number_format: Literal[P.NUMBER_FORMATS] | None = None  # type: ignore[valid-type]
    week_start: Literal[P.WEEK_STARTS] | None = None  # type: ignore[valid-type]
    theme: Literal[P.THEMES] | None = None  # type: ignore[valid-type]
    notifications: NotificationPrefs | None = None
    privacy: PrivacyPrefs | None = None

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str | None) -> str | None:
        if v is None:
            return None
        try:
            return validate_currency(v)
        except MoneyError as e:
            raise ValueError(str(e)) from e

    @field_validator("timezone")
    @classmethod
    def _tz(cls, v: str | None) -> str | None:
        if v is not None and not valid_timezone(v):
            raise ValueError("Unknown timezone.")
        return v

    @field_validator("input_languages")
    @classmethod
    def _dedupe(cls, v: list[str] | None) -> list[str] | None:
        return list(dict.fromkeys(v)) if v else v

    @model_validator(mode="after")
    def _no_nulls(self) -> PreferencesPatch:
        return self


class PreferencesOut(ResponseModel):
    currency: str
    ui_language: str
    input_languages: list[str]
    timezone: str
    date_format: str
    number_format: str
    week_start: str
    theme: str
    notifications: dict[str, bool]
    privacy: dict[str, bool]


class DeletionRequestIn(StrictModel):
    password: str = Field(min_length=1, max_length=256)


class DeletionRequestOut(ResponseModel):
    confirmation_token: str
    expires_at: datetime
    confirm_phrase: str
    scope: list[str]
    retention_notice: str


class DeletionConfirmIn(StrictModel):
    confirmation_token: str = Field(min_length=16, max_length=128)
    confirm_phrase: str = Field(max_length=40)


class DeletionReceipt(ResponseModel):
    deleted_user_ref: str
    deleted_records: dict[str, int]
    completed_at: str
    retention_notice: str


RETENTION_NOTICE = (
    "All of your data has been deleted from the live database. Encrypted database backups kept by our "
    "hosting provider may still contain it until they expire under the provider's backup retention "
    "schedule; backups are not edited individually. A non-identifying record that a deletion occurred is kept."
)
DELETION_SCOPE = [
    "Your profile, preferences and login",
    "All sessions on every device",
    "Your tracking accounts, categories and payment methods",
    "All transactions, transfers, refunds, recurring rules and their history",
    "Security and activity logs linked to you",
]


def profile_out(user: dict[str, Any]) -> ProfileOut:
    p = user["profile"]
    return ProfileOut(id=user["_id"], email=user["email"], email_verified=bool(user.get("email_verified_at")),
                      status=user["status"], display_name=p["display_name"], full_name=p.get("full_name"),
                      onboarding_completed=bool(p.get("onboarding_completed_at")), created_at=user["created_at"])


# ---------------------------------------------------------------- routes

@router.get("", response_model=ProfileOut)
def get_me(auth: Auth) -> ProfileOut:
    return profile_out(auth.user)


@router.patch("", response_model=ProfileOut)
def patch_me(body: ProfilePatch, auth: Auth, ip: ClientIP) -> ProfileOut:
    return profile_out(service.update_profile(auth, body.model_dump(exclude_none=True), ip))


@router.get("/preferences", response_model=PreferencesOut)
def get_preferences(auth: Auth) -> PreferencesOut:
    return PreferencesOut(**auth.user["preferences"])


@router.patch("/preferences", response_model=PreferencesOut)
def patch_preferences(body: PreferencesPatch, auth: Auth, ip: ClientIP) -> PreferencesOut:
    changes = body.model_dump(exclude_none=True)
    changes = {k: v for k, v in changes.items() if v != {}}
    return PreferencesOut(**service.update_preferences(auth, changes, ip)["preferences"])


@router.get("/export", summary="Download all of your data as JSON (requires recent re-authentication)")
def export(auth: Auth, ip: ClientIP) -> StreamingResponse:
    stream = service.export_stream(auth, ip)
    return StreamingResponse(stream, media_type="application/json", headers={
        "Content-Disposition": 'attachment; filename="expense-tracker-export.json"',
        "Cache-Control": "no-store",
    })


@router.post("/deletion-request", response_model=DeletionRequestOut)
def deletion_request(body: DeletionRequestIn, auth: Auth, ip: ClientIP) -> DeletionRequestOut:
    token, expires = service.request_deletion(auth, body.password, ip)
    return DeletionRequestOut(confirmation_token=token, expires_at=expires,
                              confirm_phrase=service.DELETION_CONFIRM_PHRASE, scope=DELETION_SCOPE,
                              retention_notice=RETENTION_NOTICE)


@router.post("/deletion-request/confirm", response_model=DeletionReceipt)
def deletion_confirm(body: DeletionConfirmIn, auth: Auth, ip: ClientIP) -> DeletionReceipt:
    receipt = service.confirm_deletion(auth, body.confirmation_token, body.confirm_phrase, ip)
    return DeletionReceipt(**receipt, retention_notice=RETENTION_NOTICE)
