"""EMAIL_BACKEND=disabled: accounts work without any email delivery."""

from __future__ import annotations

from collections.abc import Iterator

import pytest

from app.config import get_settings
from tests.conftest import PASSWORD

API = "/api/v1"


@pytest.fixture
def email_disabled() -> Iterator[None]:
    s = get_settings()
    previous = s.email_backend
    s.email_backend = "disabled"
    yield
    s.email_backend = previous


def test_register_then_sign_in_without_verification(client, mailbox, email_disabled):
    email = "no_mail_user@example.com"
    sent_before = len(mailbox.sent)
    r = client.post(f"{API}/auth/register", json={"email": email, "password": PASSWORD, "display_name": "Nomail"})
    assert r.status_code == 202, r.text
    assert r.json()["message"] == "Account created. You can sign in now."
    assert len(mailbox.sent) == sent_before, "no email may be sent when email is disabled"

    r = client.post(f"{API}/auth/login", json={"email": email, "password": PASSWORD})
    assert r.status_code == 200, r.text
    me = client.get(f"{API}/users/me", headers={"Authorization": f"Bearer {r.json()['access_token']}"})
    assert me.status_code == 200, me.text
    assert me.json()["email_verified"] is True


def test_register_existing_email_says_so(client, email_disabled):
    email = "no_mail_dupe@example.com"
    body = {"email": email, "password": PASSWORD, "display_name": "Dupe"}
    assert client.post(f"{API}/auth/register", json=body).status_code == 202
    r = client.post(f"{API}/auth/register", json=body)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "email_taken"


def test_forgot_password_unavailable(client, email_disabled):
    r = client.post(f"{API}/auth/forgot-password", json={"email": "anyone@example.com"})
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "email_disabled"


def test_production_accepts_disabled_but_not_dev_outbox():
    from pydantic import ValidationError

    from app.config import Settings

    # The test environment lowers argon2 cost on purpose; production requires real values.
    strong = {"argon2_time_cost": 3, "argon2_memory_cost_kib": 65536, "_env_file": None}
    s = Settings(app_env="production", email_backend="disabled", **strong)
    assert s.email_enabled is False
    with pytest.raises(ValidationError, match="dev_outbox"):
        Settings(app_env="production", email_backend="dev_outbox", **strong)
