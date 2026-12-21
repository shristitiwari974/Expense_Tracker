"""FastAPI application factory: middleware, error handling, routers."""

from __future__ import annotations

import logging
import time
import uuid
from collections.abc import Awaitable, Callable
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pymongo.errors import ConnectionFailure, DuplicateKeyError, OperationFailure, PyMongoError
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.config import get_settings
from app.core.errors import AppError
from app.core.logging import configure_logging, log_event, request_id_var

API_PREFIX = "/api/v1"


def _error(status: int, code: str, message: str, details: Any = None, headers: dict[str, str] | None = None
           ) -> JSONResponse:
    return JSONResponse(status_code=status, headers=headers, content={
        "error": {"code": code, "message": message, "details": details, "request_id": request_id_var.get()}})


class BodySizeLimitMiddleware:
    """Reject request bodies above MAX_REQUEST_BYTES, including chunked bodies without Content-Length.

    `path_limits` raises the limit for specific exact paths only (e.g. document upload for reading)."""

    def __init__(self, app: ASGIApp, max_bytes: int, path_limits: dict[str, int] | None = None) -> None:
        self.app, self.default_max_bytes = app, max_bytes
        self.path_limits = path_limits or {}

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        max_bytes = self.path_limits.get(scope.get("path", ""), self.default_max_bytes)
        for name, value in scope.get("headers", []):
            if name == b"content-length" and value.isdigit() and int(value) > max_bytes:
                await _error(413, "payload_too_large", "Request body is too large.")(scope, receive, send)
                return
        received = 0

        async def limited_receive() -> Message:
            nonlocal received
            msg = await receive()
            if msg["type"] == "http.request":
                received += len(msg.get("body", b""))
                if received > max_bytes:
                    raise _PayloadTooLarge()
            return msg

        try:
            await self.app(scope, limited_receive, send)
        except _PayloadTooLarge:
            await _error(413, "payload_too_large", "Request body is too large.")(scope, receive, send)


class _PayloadTooLarge(Exception):
    pass


SECURITY_HEADERS = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cross-Origin-Opener-Policy": "same-origin",
    "Cross-Origin-Resource-Policy": "same-origin",
    "Permissions-Policy": "geolocation=(), camera=(), microphone=()",
}


def create_app() -> FastAPI:
    settings = get_settings()
    configure_logging()

    @asynccontextmanager
    async def lifespan(_: FastAPI):  # noqa: ANN202
        yield
        if settings.app_env != "test":  # tests run several app clients against one shared pool
            from app.db import close_client

            close_client()

    docs_enabled = settings.app_env != "production"
    app = FastAPI(
        title="Expense Tracker API", version="1.0.0", lifespan=lifespan,
        docs_url=f"{API_PREFIX}/docs" if docs_enabled else None,
        openapi_url=f"{API_PREFIX}/openapi.json" if docs_enabled else None, redoc_url=None,
    )

    @app.middleware("http")
    async def request_context(request: Request, call_next: Callable[[Request], Awaitable[Any]]) -> Any:
        rid = request.headers.get("x-request-id", "")
        rid = rid if (0 < len(rid) <= 64 and rid.replace("-", "").isalnum()) else uuid.uuid4().hex
        token = request_id_var.set(rid)
        start = time.perf_counter()
        try:
            response = await call_next(request)
        finally:
            request_id_var.reset(token)
        response.headers["X-Request-ID"] = rid
        for k, v in SECURITY_HEADERS.items():
            response.headers.setdefault(k, v)
        if request.url.path.startswith(API_PREFIX):
            response.headers.setdefault("Cache-Control", "no-store")
        if settings.app_env == "production":
            response.headers["Strict-Transport-Security"] = "max-age=63072000; includeSubDomains"
        request_id_var.set(rid)
        log_event("http.request", method=request.method, path=request.url.path, status=response.status_code,
                  duration_ms=round((time.perf_counter() - start) * 1000, 1))
        return response

    app.add_middleware(BodySizeLimitMiddleware, max_bytes=settings.max_request_bytes,
                       path_limits={f"{API_PREFIX}/ai/extract": settings.ai_extract_max_request_bytes,
                                    f"{API_PREFIX}/ai/transcribe": settings.ai_transcribe_max_request_bytes})
    if settings.cors_origins:
        app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins, allow_credentials=False,
                           allow_methods=["GET", "POST", "PATCH", "DELETE"],
                           allow_headers=["Authorization", "Content-Type", "Idempotency-Key", "X-Request-ID"],
                           max_age=600)

    @app.exception_handler(AppError)
    async def _app_error(_: Request, exc: AppError) -> JSONResponse:
        headers = {"Retry-After": str(exc.retry_after)} if hasattr(exc, "retry_after") else None
        if exc.status_code >= 500 or exc.status_code in (401, 403, 409, 429):
            log_event("http.app_error", level=logging.WARNING, code=exc.code, status=exc.status_code)
        return _error(exc.status_code, exc.code, exc.message, exc.details, headers)

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        details: dict[str, list[str]] = {}
        for err in exc.errors():
            loc = [str(p) for p in err.get("loc", ()) if p not in ("body", "query", "path")]
            msg = str(err.get("msg", "Invalid value")).removeprefix("Value error, ")
            details.setdefault(".".join(loc) or "request", []).append(msg)
        # NB: we never echo the submitted input back (it may contain passwords).
        log_event("http.validation_failed", fields=sorted(details))
        return _error(422, "validation_failed", "Some fields are invalid.", details)

    @app.exception_handler(DuplicateKeyError)
    async def _dup(_: Request, exc: DuplicateKeyError) -> JSONResponse:
        log_event("db.duplicate_key", level=logging.WARNING)
        return _error(409, "conflict", "This record already exists.")

    @app.exception_handler(ConnectionFailure)
    async def _db_down(_: Request, exc: ConnectionFailure) -> JSONResponse:
        log_event("db.unavailable", level=logging.ERROR, exc_type=type(exc).__name__)
        return _error(503, "service_unavailable", "The service is temporarily unavailable. Nothing was saved.")

    @app.exception_handler(PyMongoError)
    async def _db_error(_: Request, exc: PyMongoError) -> JSONResponse:
        code = exc.code if isinstance(exc, OperationFailure) else None
        log_event("db.error", level=logging.ERROR, exc_type=type(exc).__name__, mongo_code=code)
        return _error(500, "internal_error", "Something went wrong. Nothing was saved; please try again.")

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception) -> JSONResponse:
        logging.getLogger("expense_tracker").exception("unhandled_exception", extra={"fields": {}})
        return _error(500, "internal_error", "Something went wrong. Please try again.")

    from app.accounts.router import router as accounts_router
    from app.ai.router import router as ai_router
    from app.auth.router import router as auth_router
    from app.budgets.router import router as budgets_router
    from app.ledger.router import routers as ledger_routers
    from app.users.router import router as users_router

    for r in (auth_router, users_router, accounts_router, *ledger_routers, budgets_router, ai_router):
        app.include_router(r, prefix=API_PREFIX)

    @app.get(f"{API_PREFIX}/health", tags=["meta"])
    def health() -> dict[str, str]:
        from app.db import get_db

        get_db().command("ping")
        return {"status": "ok"}

    return app


app = create_app()
