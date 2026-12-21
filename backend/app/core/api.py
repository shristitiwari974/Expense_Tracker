"""Shared API plumbing: strict request base model, auth dependencies, client IP."""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Header, Request
from pydantic import BaseModel, ConfigDict

from app.auth import service as auth_service
from app.auth.service import AuthContext
from app.core.errors import Unauthenticated


class StrictModel(BaseModel):
    """Request bodies reject unknown fields, so clients can't smuggle `user_id`, `email_verified_at`, etc."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)


class ResponseModel(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class Message(ResponseModel):
    message: str


def client_ip(request: Request) -> str | None:
    # Direct peer address. If deployed behind a proxy, configure uvicorn --proxy-headers with a
    # trusted --forwarded-allow-ips list so this reflects the real client (see docs/security.md).
    return request.client.host if request.client else None


def get_auth(authorization: Annotated[str | None, Header()] = None) -> AuthContext:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise Unauthenticated()
    return auth_service.authenticate(authorization[7:].strip())


Auth = Annotated[AuthContext, Depends(get_auth)]
ClientIP = Annotated[str | None, Depends(client_ip)]
