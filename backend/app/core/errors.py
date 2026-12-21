"""Domain errors and their mapping to safe, consistent API error responses.

Every error response has the shape:
    {"error": {"code": str, "message": str, "details": object | null, "request_id": str}}
Stack traces and internal details are never returned to clients.
"""

from __future__ import annotations

from typing import Any


class AppError(Exception):
    status_code = 400
    code = "bad_request"
    message = "The request could not be processed."

    def __init__(self, message: str | None = None, *, code: str | None = None, details: Any = None):
        super().__init__(message or self.message)
        self.message = message or self.message
        if code:
            self.code = code
        self.details = details


class ValidationFailed(AppError):
    status_code = 422
    code = "validation_failed"
    message = "Some fields are invalid."


class Unauthenticated(AppError):
    status_code = 401
    code = "unauthenticated"
    message = "Authentication is required."


class Forbidden(AppError):
    status_code = 403
    code = "forbidden"
    message = "You are not allowed to perform this action."


class NotFound(AppError):
    """Also used for resources owned by another user, so existence is never leaked (no IDOR oracle)."""

    status_code = 404
    code = "not_found"
    message = "The requested resource was not found."


class Conflict(AppError):
    status_code = 409
    code = "conflict"
    message = "The request conflicts with the current state."


class PreconditionFailed(AppError):
    status_code = 409
    code = "version_conflict"
    message = "This record was changed by another request. Reload it and try again."


class PayloadTooLarge(AppError):
    status_code = 413
    code = "payload_too_large"
    message = "Request body is too large."


class RateLimited(AppError):
    status_code = 429
    code = "rate_limited"
    message = "Too many attempts. Please wait and try again."

    def __init__(self, retry_after: int = 60, **kw: Any):
        super().__init__(**kw)
        self.retry_after = retry_after


class ReauthRequired(AppError):
    status_code = 403
    code = "reauthentication_required"
    message = "Please confirm your password to continue."


class ServiceUnavailable(AppError):
    status_code = 503
    code = "service_unavailable"
    message = "A required service is temporarily unavailable."
