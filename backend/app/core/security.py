"""Password hashing, password policy and opaque token primitives.

* Passwords: argon2id via argon2-cffi (maintained, OWASP-recommended).
* Tokens: 256-bit random values from `secrets`; only SHA-256 digests are stored server-side,
  so a database leak does not yield usable session / verification / reset tokens.
"""

from __future__ import annotations

import hashlib
import hmac
import secrets
import unicodedata
from functools import lru_cache

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError

from app.config import get_settings

PASSWORD_MIN_LENGTH = 10
PASSWORD_MAX_LENGTH = 128

# Small deny-list of the most common passwords (case-insensitive). Not exhaustive by design;
# length + this list + context checks give a reasonable baseline without a network dependency.
_COMMON_PASSWORDS = {
    "password", "password1", "password123", "passw0rd", "1234567890", "12345678910", "qwertyuiop",
    "iloveyou12", "welcome123", "admin12345", "letmein123", "qwerty1234", "1q2w3e4r5t", "abc1234567",
    "password@123", "india12345", "monkey1234", "dragon1234", "sunshine12", "football12", "princess12",
    "0987654321", "1111111111", "asdfghjkl1", "zaq12wsxcde", "changeme123",
}


@lru_cache
def _hasher() -> PasswordHasher:
    s = get_settings()
    return PasswordHasher(
        time_cost=s.argon2_time_cost, memory_cost=s.argon2_memory_cost_kib, parallelism=s.argon2_parallelism
    )


def normalize_password(password: str) -> str:
    return unicodedata.normalize("NFKC", password)


def password_problems(password: str, *, email: str | None = None, display_name: str | None = None) -> list[str]:
    """Return human-readable reasons the password is unacceptable (empty list == acceptable)."""
    problems: list[str] = []
    pw = normalize_password(password)
    if len(pw) < PASSWORD_MIN_LENGTH:
        problems.append(f"Password must be at least {PASSWORD_MIN_LENGTH} characters.")
    if len(pw) > PASSWORD_MAX_LENGTH:
        problems.append(f"Password must be at most {PASSWORD_MAX_LENGTH} characters.")
    if pw.strip() == "" or len(set(pw)) < 4:
        problems.append("Password is too repetitive.")
    lowered = pw.lower()
    if lowered in _COMMON_PASSWORDS:
        problems.append("Password is too common.")
    if email:
        local = email.split("@", 1)[0].lower()
        if len(local) >= 4 and local in lowered:
            problems.append("Password must not contain your email address.")
    if display_name and len(display_name) >= 4 and display_name.lower() in lowered:
        problems.append("Password must not contain your name.")
    return problems


def hash_password(password: str) -> str:
    return _hasher().hash(normalize_password(password))


def verify_password(password_hash: str, password: str) -> bool:
    try:
        return _hasher().verify(password_hash, normalize_password(password))
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        return False


def password_needs_rehash(password_hash: str) -> bool:
    try:
        return _hasher().check_needs_rehash(password_hash)
    except InvalidHashError:
        return True


# A valid hash of a random value, used to equalize timing when the account does not exist.
@lru_cache
def dummy_password_hash() -> str:
    return hash_password(secrets.token_urlsafe(24))


def generate_token(nbytes: int = 32) -> str:
    return secrets.token_urlsafe(nbytes)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def constant_time_equals(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


def normalize_email(email: str) -> str:
    """Canonical form used for uniqueness: NFKC, trimmed, lower-cased (whole address).

    We intentionally do NOT strip dots or +tags: those can be distinct mailboxes on many providers.
    """
    return unicodedata.normalize("NFKC", email).strip().lower()
