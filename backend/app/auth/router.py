"""/auth endpoints (registration, verification, login, refresh, sessions, passwords)."""

from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Header, Response, status
from pydantic import EmailStr, Field, field_validator

from app.auth import service
from app.core.api import Auth, ClientIP, Message, ResponseModel, StrictModel
from app.core.money import MoneyError, validate_currency
from app.core.util import clean_text, valid_timezone

router = APIRouter(prefix="/auth", tags=["auth"])

Password = Annotated[str, Field(min_length=1, max_length=256)]
Token = Annotated[str, Field(min_length=16, max_length=128)]


class RegisterIn(StrictModel):
    email: EmailStr = Field(max_length=254)
    password: Password
    display_name: str = Field(min_length=1, max_length=60)
    currency: str = "INR"
    timezone: str = "Asia/Kolkata"

    @field_validator("display_name")
    @classmethod
    def _name(cls, v: str) -> str:
        cleaned = clean_text(v, max_len=60)
        if not cleaned:
            raise ValueError("Display name is required.")
        return cleaned

    @field_validator("currency")
    @classmethod
    def _cur(cls, v: str) -> str:
        try:
            return validate_currency(v)
        except MoneyError as e:
            raise ValueError(str(e)) from e

    @field_validator("timezone")
    @classmethod
    def _tz(cls, v: str) -> str:
        if not valid_timezone(v):
            raise ValueError("Unknown timezone.")
        return v


class EmailIn(StrictModel):
    email: EmailStr = Field(max_length=254)


class TokenIn(StrictModel):
    token: Token


class LoginIn(StrictModel):
    email: EmailStr = Field(max_length=254)
    password: Password
    device_name: str | None = Field(default=None, max_length=80)
    platform: Literal["android", "ios", "web", "other"] | None = None


class RefreshIn(StrictModel):
    refresh_token: str = Field(min_length=10, max_length=200)


class ResetPasswordIn(StrictModel):
    token: Token
    new_password: Password


class ChangePasswordIn(StrictModel):
    current_password: Password
    new_password: Password


class ReauthIn(StrictModel):
    password: Password


class TokensOut(ResponseModel):
    token_type: Literal["Bearer"] = "Bearer"  # noqa: S105
    session_id: str
    access_token: str
    access_expires_at: datetime
    refresh_token: str
    refresh_expires_at: datetime


class SessionOut(ResponseModel):
    id: str
    device_name: str | None
    platform: str | None
    ip_prefix: str | None
    created_at: datetime
    last_seen_at: datetime | None
    current: bool


class ReauthOut(ResponseModel):
    reauthenticated_at: datetime
    valid_for_seconds: int


def _tokens(t: service.IssuedTokens) -> TokensOut:
    return TokensOut(session_id=t.session_id, access_token=t.access_token, access_expires_at=t.access_expires_at,
                     refresh_token=t.refresh_token, refresh_expires_at=t.refresh_expires_at)


@router.post("/register", status_code=status.HTTP_202_ACCEPTED, response_model=Message,
             summary="Register (always returns the same generic response to avoid account enumeration)")
def register(body: RegisterIn, ip: ClientIP) -> Message:
    return Message(message=service.register(email=str(body.email), password=body.password,
                                            display_name=body.display_name, currency=body.currency,
                                            timezone=body.timezone, ip=ip))


@router.post("/verify-email", response_model=Message)
def verify_email(body: TokenIn, ip: ClientIP) -> Message:
    service.verify_email(body.token, ip)
    return Message(message="Your email is verified. You can sign in now.")


@router.post("/resend-verification", status_code=status.HTTP_202_ACCEPTED, response_model=Message)
def resend_verification(body: EmailIn, ip: ClientIP) -> Message:
    return Message(message=service.resend_verification(str(body.email), ip))


@router.post("/login", response_model=TokensOut)
def login(body: LoginIn, ip: ClientIP, response: Response,
          user_agent: Annotated[str | None, Header()] = None) -> TokensOut:
    response.headers["Cache-Control"] = "no-store"
    return _tokens(service.login(email=str(body.email), password=body.password, device_name=body.device_name,
                                 platform=body.platform, user_agent=user_agent, ip=ip))


@router.post("/refresh", response_model=TokensOut)
def refresh(body: RefreshIn, ip: ClientIP, response: Response) -> TokensOut:
    response.headers["Cache-Control"] = "no-store"
    return _tokens(service.refresh(body.refresh_token, ip))


@router.post("/logout", status_code=status.HTTP_204_NO_CONTENT)
def logout(auth: Auth, ip: ClientIP) -> Response:
    service.logout(auth, ip)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/forgot-password", status_code=status.HTTP_202_ACCEPTED, response_model=Message)
def forgot_password(body: EmailIn, ip: ClientIP) -> Message:
    return Message(message=service.forgot_password(str(body.email), ip))


@router.post("/reset-password", response_model=Message)
def reset_password(body: ResetPasswordIn, ip: ClientIP) -> Message:
    service.reset_password(body.token, body.new_password, ip)
    return Message(message="Your password has been reset. Sign in with your new password.")


@router.post("/change-password", response_model=Message)
def change_password(body: ChangePasswordIn, auth: Auth, ip: ClientIP) -> Message:
    service.change_password(auth, body.current_password, body.new_password, ip)
    return Message(message="Password changed. Other devices have been signed out.")


@router.post("/reauthenticate", response_model=ReauthOut)
def reauthenticate(body: ReauthIn, auth: Auth, ip: ClientIP) -> ReauthOut:
    from app.config import get_settings

    at = service.reauthenticate(auth, body.password, ip)
    return ReauthOut(reauthenticated_at=at, valid_for_seconds=get_settings().reauth_window_seconds)


@router.get("/sessions", response_model=list[SessionOut])
def sessions(auth: Auth) -> list[SessionOut]:
    return [SessionOut(id=s["_id"], device_name=s.get("device_name"), platform=s.get("platform"),
                       ip_prefix=s.get("ip_prefix"), created_at=s["created_at"], last_seen_at=s.get("last_seen_at"),
                       current=s["_id"] == auth.session_id) for s in service.list_sessions(auth)]


@router.delete("/sessions/{session_id}", status_code=status.HTTP_204_NO_CONTENT)
def revoke_session(session_id: str, auth: Auth, ip: ClientIP) -> Response:
    service.revoke_session(auth, session_id, ip)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.delete("/sessions", response_model=Message, summary="Revoke all sessions except the current one")
def revoke_other_sessions(auth: Auth, ip: ClientIP) -> Message:
    n = service.revoke_other_sessions(auth, ip)
    return Message(message=f"Signed out of {n} other session(s).")
