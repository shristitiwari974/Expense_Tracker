"""Test harness.

* Unit tests (tests/unit) need no database.
* Everything else runs against a REAL MongoDB (the Atlas cluster from backend/.env) but in an
  isolated, uniquely named database ending in `_test`, which is created, migrated and dropped by
  this session. The harness refuses to run against any database whose name does not end in `_test`.
* Production security settings are not weakened, except argon2 cost (speed) and the per-IP auth
  rate limit (all test traffic comes from one IP); dedicated tests re-enable tight limits.
"""

from __future__ import annotations

import os
import re
import uuid
from collections.abc import Iterator
from typing import Any

import pytest

os.environ["APP_ENV"] = "test"
os.environ.setdefault("ARGON2_TIME_COST", "1")
os.environ.setdefault("ARGON2_MEMORY_COST_KIB", "8192")
os.environ.setdefault("ARGON2_PARALLELISM", "1")
os.environ["AUTH_REQUESTS_PER_IP_PER_MINUTE"] = "1000000"
os.environ["EMAIL_BACKEND"] = "dev_outbox"

from app.config import get_settings  # noqa: E402
from app.core.email import CapturingSender, set_sender  # noqa: E402

settings = get_settings()
HAS_DB = bool(settings.mongodb_uri)
DB_REQUIRED_REASON = "MONGODB_URI is not configured in backend/.env - database tests cannot run"

_TEST_DB = f"{settings.mongodb_test_db.removesuffix('_test')}_{uuid.uuid4().hex[:8]}_test"


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    for item in items:
        path = str(item.fspath).replace("\\", "/")
        for folder in ("unit", "integration", "security", "accounting", "performance"):
            if f"/tests/{folder}/" in path:
                item.add_marker(getattr(pytest.mark, folder))
        if "/tests/unit/" not in path and not HAS_DB:
            item.add_marker(pytest.mark.skip(reason=DB_REQUIRED_REASON))


@pytest.fixture(scope="session")
def database() -> Iterator[Any]:
    if not HAS_DB:
        pytest.skip(DB_REQUIRED_REASON)
    assert _TEST_DB.endswith("_test"), "refusing to run tests against a non-test database"
    from app import db as dbmod
    from app.migrations.runner import migrate

    dbmod.set_db_name_override(_TEST_DB)
    database = dbmod.get_db()
    migrate(database)
    yield database
    dbmod.get_client().drop_database(_TEST_DB)
    dbmod.set_db_name_override(None)


@pytest.fixture(scope="session")
def mailbox() -> Iterator[CapturingSender]:
    sender = CapturingSender()
    set_sender(sender)
    yield sender
    set_sender(None)


@pytest.fixture(scope="session")
def client(database: Any, mailbox: CapturingSender) -> Iterator[Any]:
    from fastapi.testclient import TestClient

    from app.main import app

    with TestClient(app, raise_server_exceptions=False) as c:
        yield c


TOKEN_RE = re.compile(r"paste this code in the app: (\S+)")


def last_token(mailbox: CapturingSender, to: str, kind: str) -> str:
    for msg in reversed(mailbox.sent):
        if msg.to.lower() == to.lower() and msg.kind == kind:
            m = TOKEN_RE.search(msg.text)
            assert m, "token not found in email"
            return m.group(1)
    raise AssertionError(f"no {kind} email to {to}")


class User:
    def __init__(self, client: Any, email: str, password: str, tokens: dict[str, Any]):
        self.client, self.email, self.password, self.tokens = client, email, password, tokens

    @property
    def h(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.tokens['access_token']}"}

    def get(self, url: str, **kw: Any) -> Any:
        return self.client.get(url, headers={**self.h, **kw.pop("headers", {})}, **kw)

    def post(self, url: str, json: Any = None, key: str | None = None, **kw: Any) -> Any:
        headers = {**self.h, **kw.pop("headers", {})}
        if key:
            headers["Idempotency-Key"] = key
        return self.client.post(url, json=json, headers=headers, **kw)

    def patch(self, url: str, json: Any, **kw: Any) -> Any:
        return self.client.patch(url, json=json, headers={**self.h, **kw.pop("headers", {})}, **kw)

    def delete(self, url: str, **kw: Any) -> Any:
        return self.client.delete(url, headers={**self.h, **kw.pop("headers", {})}, **kw)


PASSWORD = "Correct-Horse-42-battery"


def make_user(client: Any, mailbox: CapturingSender, *, currency: str = "INR", timezone: str = "Asia/Kolkata",
              name: str = "Asha") -> User:
    email = f"user_{uuid.uuid4().hex[:10]}@example.com"
    r = client.post("/api/v1/auth/register", json={"email": email, "password": PASSWORD, "display_name": name,
                                                  "currency": currency, "timezone": timezone})
    assert r.status_code == 202, r.text
    token = last_token(mailbox, email, "verify_email")
    assert client.post("/api/v1/auth/verify-email", json={"token": token}).status_code == 200
    r = client.post("/api/v1/auth/login", json={"email": email, "password": PASSWORD, "platform": "android"})
    assert r.status_code == 200, r.text
    return User(client, email, PASSWORD, r.json())


@pytest.fixture
def user(client: Any, mailbox: CapturingSender) -> User:
    return make_user(client, mailbox)


@pytest.fixture
def other_user(client: Any, mailbox: CapturingSender) -> User:
    return make_user(client, mailbox, name="Bilal")


def key() -> str:
    return uuid.uuid4().hex


@pytest.fixture
def accounts(user: User) -> dict[str, dict[str, Any]]:
    out = {}
    for name, t in (("Savings", "savings_bank"), ("Wallet", "digital_wallet"), ("Cash", "cash")):
        r = user.post("/api/v1/accounts", {"name": name, "type": t})
        assert r.status_code == 201, r.text
        out[name] = r.json()
    return out


def expense(u: User, amount: str = "250.50", **extra: Any) -> dict[str, Any]:
    body = {"type": "expense", "amount": amount, "title": "Lunch", **extra}
    r = u.post("/api/v1/transactions", body, key=key())
    assert r.status_code == 201, r.text
    return r.json()["transaction"]
