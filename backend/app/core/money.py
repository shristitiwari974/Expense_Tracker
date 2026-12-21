"""Exact money handling: decimal strings <-> integer minor units.

Rules:
* Amounts are stored and computed as Python ints / BSON int64 in *minor units* (paise for INR).
* Input is accepted only as a plain decimal string (e.g. "250.50"); JSON floats are rejected at
  the schema layer, so no binary floating-point value ever reaches this module.
* Input with more fractional digits than the currency allows is REJECTED, never rounded.
* MAX_MINOR keeps every value below 2**53 so JavaScript clients can represent it exactly.
"""

from __future__ import annotations

import re
from decimal import Decimal, InvalidOperation

# ISO 4217 code -> number of minor-unit digits.
CURRENCY_EXPONENTS: dict[str, int] = {
    "INR": 2, "USD": 2, "EUR": 2, "GBP": 2, "AED": 2, "SGD": 2, "AUD": 2, "CAD": 2, "CHF": 2,
    "CNY": 2, "HKD": 2, "NZD": 2, "SAR": 2, "QAR": 2, "LKR": 2, "NPR": 2, "BDT": 2, "PKR": 2,
    "THB": 2, "MYR": 2, "ZAR": 2, "SEK": 2, "NOK": 2, "DKK": 2,
    "JPY": 0, "KRW": 0, "IDR": 2, "VND": 0,
    "KWD": 3, "BHD": 3, "OMR": 3,
}
SUPPORTED_CURRENCIES = frozenset(CURRENCY_EXPONENTS)

MAX_MINOR = 999_999_999_999_999  # < 2**53 (9_007_199_254_740_992)

_AMOUNT_RE = re.compile(r"^(?P<int>[0-9]{1,16})(?:\.(?P<frac>[0-9]{1,6}))?$")


class MoneyError(ValueError):
    pass


def validate_currency(code: str) -> str:
    if not isinstance(code, str):
        raise MoneyError("Currency must be a 3-letter ISO code.")
    c = code.strip().upper()
    if c not in SUPPORTED_CURRENCIES:
        raise MoneyError(f"Unsupported currency '{code}'.")
    return c


def to_minor(amount: str, currency: str) -> int:
    """Convert a user-entered decimal string to integer minor units, exactly, or raise MoneyError."""
    if not isinstance(amount, str):
        raise MoneyError("Amount must be a decimal string such as \"250.50\".")
    cur = validate_currency(currency)
    exp = CURRENCY_EXPONENTS[cur]
    text = amount.strip()
    m = _AMOUNT_RE.fullmatch(text)
    if not m:
        raise MoneyError("Amount must be a positive number with digits and an optional decimal point.")
    frac = m.group("frac") or ""
    # Trailing zeros beyond the currency precision are harmless ("10.500" INR == 10.50);
    # any non-zero digit beyond it would require rounding, which we refuse.
    if len(frac) > exp:
        if frac[exp:].strip("0"):
            places = "no decimal places" if exp == 0 else f"at most {exp} decimal places"
            raise MoneyError(f"{cur} amounts allow {places}.")
        frac = frac[:exp]
    try:
        value = Decimal(m.group("int") + ("." + frac if frac else ""))
    except InvalidOperation as exc:  # pragma: no cover - regex already guarantees validity
        raise MoneyError("Invalid amount.") from exc
    minor = int(value.scaleb(exp))
    if Decimal(minor) != value.scaleb(exp):  # pragma: no cover - defensive exactness check
        raise MoneyError("Amount cannot be represented exactly.")
    if minor <= 0:
        raise MoneyError("Amount must be greater than zero.")
    if minor > MAX_MINOR:
        raise MoneyError("Amount exceeds the maximum supported value.")
    return minor


def from_minor(minor: int, currency: str) -> str:
    """Format minor units as a canonical decimal string (no grouping, '.' separator)."""
    if not isinstance(minor, int) or isinstance(minor, bool):
        raise MoneyError("Minor units must be an integer.")
    exp = CURRENCY_EXPONENTS[validate_currency(currency)]
    sign = "-" if minor < 0 else ""
    digits = str(abs(minor))
    if exp == 0:
        return sign + digits
    digits = digits.rjust(exp + 1, "0")
    return f"{sign}{digits[:-exp]}.{digits[-exp:]}"


def validate_minor(minor: int) -> int:
    if not isinstance(minor, int) or isinstance(minor, bool):
        raise MoneyError("Minor units must be an integer.")
    if minor <= 0 or minor > MAX_MINOR:
        raise MoneyError("Amount is out of range.")
    return minor
