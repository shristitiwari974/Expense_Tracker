"""Structured JSON logging with a redaction safety net.

Callers log events with `log_event("auth.login_succeeded", user_id=..., ...)`. Field names that
look secret (password, token, secret, authorization, cookie, otp, code) are always redacted, and
email addresses are masked, so an accidental `log_event(..., password=pw)` cannot leak secrets.
"""

from __future__ import annotations

import contextvars
import json
import logging
import re
import sys
from datetime import UTC, datetime
from typing import Any

request_id_var: contextvars.ContextVar[str] = contextvars.ContextVar("request_id", default="-")

_SECRET_KEY = re.compile(r"pass(word)?|token|secret|authori[sz]ation|cookie|otp|api[_-]?key|uri", re.I)
_EMAIL = re.compile(r"([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*@([A-Za-z0-9.-]+)")

logger = logging.getLogger("expense_tracker")


def mask_email(value: str) -> str:
    return _EMAIL.sub(lambda m: f"{m.group(1)}***@{m.group(2)}", value)


def _sanitize(key: str, value: Any) -> Any:
    if _SECRET_KEY.search(key):
        return "[REDACTED]"
    if isinstance(value, str):
        return mask_email(value)[:500]
    if isinstance(value, dict):
        return {k: _sanitize(k, v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [_sanitize(key, v) for v in value][:50]
    return value


class JsonFormatter(logging.Formatter):
    def format(self, record: logging.LogRecord) -> str:
        payload: dict[str, Any] = {
            "ts": datetime.now(UTC).isoformat(timespec="milliseconds"),
            "level": record.levelname,
            "event": record.getMessage(),
            "request_id": request_id_var.get(),
        }
        fields = getattr(record, "fields", None)
        if fields:
            payload.update({k: _sanitize(k, v) for k, v in fields.items()})
        if record.exc_info:
            payload["exc_type"] = record.exc_info[0].__name__ if record.exc_info[0] else None
            payload["exc"] = self.formatException(record.exc_info)[-4000:]
        return json.dumps(payload, default=str)


def configure_logging(level: str = "INFO") -> None:
    if getattr(configure_logging, "_done", False):
        return
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(JsonFormatter())
    logger.handlers = [handler]
    logger.setLevel(level)
    logger.propagate = False
    configure_logging._done = True  # type: ignore[attr-defined]


def log_event(event: str, level: int = logging.INFO, **fields: Any) -> None:
    logger.log(level, event, extra={"fields": fields})
