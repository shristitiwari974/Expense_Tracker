"""Small shared helpers: ids, clocks, text normalisation, timezone handling."""

from __future__ import annotations

import base64
import json
import re
import unicodedata
import uuid
from datetime import UTC, date, datetime, time, timedelta
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError, available_timezones


def new_id() -> str:
    return str(uuid.uuid4())


def is_uuid(value: str) -> bool:
    try:
        uuid.UUID(value)
        return True
    except (ValueError, AttributeError, TypeError):
        return False


def utcnow() -> datetime:
    # Mongo stores millisecond precision; truncate so round-trips compare equal.
    now = datetime.now(UTC)
    return now.replace(microsecond=(now.microsecond // 1000) * 1000)


def to_utc_ms(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        raise ValueError("datetime must include a timezone offset")
    dt = dt.astimezone(UTC)
    return dt.replace(microsecond=(dt.microsecond // 1000) * 1000)


_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def clean_text(value: str | None, *, max_len: int, multiline: bool = False) -> str | None:
    """NFKC-normalise, strip control characters and surrounding whitespace. Empty -> None."""
    if value is None:
        return None
    v = unicodedata.normalize("NFKC", value)
    v = _CONTROL.sub("", v)
    if not multiline:
        v = re.sub(r"[\r\n\t]+", " ", v)
    v = v.strip()
    if not v:
        return None
    if len(v) > max_len:
        raise ValueError(f"must be at most {max_len} characters")
    return v


def name_key(value: str) -> str:
    """Case/space-insensitive key for uniqueness checks (e.g. 'Food  & dining' == 'food & Dining')."""
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", value)).strip().casefold()


_ALL_TZ: frozenset[str] | None = None


def valid_timezone(tz: str) -> bool:
    global _ALL_TZ
    if _ALL_TZ is None:
        _ALL_TZ = frozenset(available_timezones())
    if tz not in _ALL_TZ:
        return False
    try:
        ZoneInfo(tz)
        return True
    except (ZoneInfoNotFoundError, ValueError):
        return False


def local_date(dt: datetime, tz: str) -> date:
    return dt.astimezone(ZoneInfo(tz)).date()


def local_day_start_utc(d: date, tz: str) -> datetime:
    return datetime.combine(d, time.min, tzinfo=ZoneInfo(tz)).astimezone(UTC)


def local_day_end_exclusive_utc(d: date, tz: str) -> datetime:
    return local_day_start_utc(d + timedelta(days=1), tz)


def encode_cursor(payload: dict[str, Any]) -> str:
    raw = json.dumps(payload, separators=(",", ":"), default=str).encode()
    return base64.urlsafe_b64encode(raw).decode().rstrip("=")


def decode_cursor(cursor: str) -> dict[str, Any]:
    pad = "=" * (-len(cursor) % 4)
    try:
        data = json.loads(base64.urlsafe_b64decode(cursor + pad))
    except (ValueError, json.JSONDecodeError) as exc:
        raise ValueError("invalid cursor") from exc
    if not isinstance(data, dict):
        raise ValueError("invalid cursor")
    return data
