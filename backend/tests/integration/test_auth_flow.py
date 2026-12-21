from datetime import timedelta

from app.core.security import hash_token
from app.core.util import utcnow
from app.db import get_db
from tests.conftest import PASSWORD, last_token, make_user

API = "/api/v1"


def test_full_registration_verification_login_logout(client, mailbox):
    email = "asha.flow@example.com"
    r = client.post(f"{API}/auth/register", json={"email": email, "password": PASSWORD, "display_name": "Asha"})
    assert r.status_code == 202
    # Unverified users can't sign in (only revealed with the correct password).
    r = client.post(f"{API}/auth/login", json={"email": email, "password": PASSWORD})
    assert r.status_code == 403 and r.json()["error"]["code"] == "email_not_verified"
    token = last_token(mailbox, email, "verify_email")
    # Only the hash is stored.
    assert get_db().one_time_tokens.find_one({"token_hash": hash_token(token)}) is not None
    assert get_db().one_time_tokens.find_one({"token_hash": token}) is None
    assert client.post(f"{API}/auth/verify-email", json={"token": token}).status_code == 200
    r = client.post(f"{API}/auth/login", json={"email": email.upper(), "password": PASSWORD, "platform": "ios"})
    assert r.status_code == 200
    tokens = r.json()
    assert tokens["access_token"].startswith("at_") and tokens["refresh_token"].startswith("rt_")
    h = {"Authorization": f"Bearer {tokens['access_token']}"}
    me = client.get(f"{API}/users/me", headers=h).json()
    assert me["email_verified"] is True and me["display_name"] == "Asha"
    assert "password_hash" not in me
    assert client.post(f"{API}/auth/logout", headers=h).status_code == 204
    assert client.get(f"{API}/users/me", headers=h).status_code == 401


def test_register_is_enumeration_safe(client, mailbox):
    u = make_user(client, mailbox)
    r1 = client.post(f"{API}/auth/register", json={"email": u.email, "password": PASSWORD, "display_name": "X"})
    r2 = client.post(f"{API}/auth/register", json={"email": "fresh_xyz@example.com", "password": PASSWORD,
                                                  "display_name": "X"})
    assert r1.status_code == r2.status_code == 202
    assert r1.json() == r2.json()
    assert any(m.kind == "account_exists" and m.to == u.email for m in mailbox.sent)
    # existing password unchanged
    assert client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD}).status_code == 200


def test_weak_password_rejected(client):
    r = client.post(f"{API}/auth/register", json={"email": "weak@example.com", "password": "password123",
                                                 "display_name": "W"})
    assert r.status_code == 422
    assert "password" in r.json()["error"]["details"]
    assert "password123" not in r.text  # input never echoed


def test_verification_token_single_use_and_expiry(client, mailbox):
    email = "single.use@example.com"
    client.post(f"{API}/auth/register", json={"email": email, "password": PASSWORD, "display_name": "S"})
    token = last_token(mailbox, email, "verify_email")
    assert client.post(f"{API}/auth/verify-email", json={"token": token}).status_code == 200
    r = client.post(f"{API}/auth/verify-email", json={"token": token})
    assert r.status_code == 400 and r.json()["error"]["code"] == "invalid_token"

    email2 = "expired.verify@example.com"
    client.post(f"{API}/auth/register", json={"email": email2, "password": PASSWORD, "display_name": "E"})
    t2 = last_token(mailbox, email2, "verify_email")
    get_db().one_time_tokens.update_one({"token_hash": hash_token(t2)},
                                        {"$set": {"expires_at": utcnow() - timedelta(seconds=1)}})
    assert client.post(f"{API}/auth/verify-email", json={"token": t2}).status_code == 400


def test_resend_verification_invalidates_old_token(client, mailbox):
    email = "resend@example.com"
    client.post(f"{API}/auth/register", json={"email": email, "password": PASSWORD, "display_name": "R"})
    old = last_token(mailbox, email, "verify_email")
    assert client.post(f"{API}/auth/resend-verification", json={"email": email}).status_code == 202
    new = last_token(mailbox, email, "verify_email")
    assert new != old
    assert client.post(f"{API}/auth/verify-email", json={"token": old}).status_code == 400
    assert client.post(f"{API}/auth/verify-email", json={"token": new}).status_code == 200
    # Unknown email: same answer.
    r = client.post(f"{API}/auth/resend-verification", json={"email": "nobody@example.com"})
    assert r.status_code == 202


def test_password_reset_flow_revokes_sessions_and_tokens(client, mailbox):
    u = make_user(client, mailbox)
    second = client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD}).json()
    r1 = client.post(f"{API}/auth/forgot-password", json={"email": u.email})
    r2 = client.post(f"{API}/auth/forgot-password", json={"email": "ghost@example.com"})
    assert r1.status_code == r2.status_code == 202 and r1.json() == r2.json()
    first_token = last_token(mailbox, u.email, "password_reset")
    client.post(f"{API}/auth/forgot-password", json={"email": u.email})
    token = last_token(mailbox, u.email, "password_reset")
    assert token != first_token
    # Weak password doesn't burn the token
    assert client.post(f"{API}/auth/reset-password", json={"token": token, "new_password": "short"}).status_code == 422
    new_pw = "Brand-New-Pass-77"
    assert client.post(f"{API}/auth/reset-password", json={"token": token, "new_password": new_pw}).status_code == 200
    # token reuse fails; the earlier token was invalidated too
    assert client.post(f"{API}/auth/reset-password", json={"token": token, "new_password": new_pw + "x"}).status_code == 400
    assert client.post(f"{API}/auth/reset-password", json={"token": first_token, "new_password": new_pw + "y"}).status_code == 400
    # all sessions revoked, refresh no longer works
    assert u.get(f"{API}/users/me").status_code == 401
    assert client.post(f"{API}/auth/refresh", json={"refresh_token": second["refresh_token"]}).status_code == 401
    assert client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD}).status_code == 401
    assert client.post(f"{API}/auth/login", json={"email": u.email, "password": new_pw}).status_code == 200


def test_refresh_rotation_and_session_restoration(client, user):
    old_refresh = user.tokens["refresh_token"]
    r = client.post(f"{API}/auth/refresh", json={"refresh_token": old_refresh})
    assert r.status_code == 200
    new = r.json()
    assert new["refresh_token"] != old_refresh and new["session_id"] == user.tokens["session_id"]
    h = {"Authorization": f"Bearer {new['access_token']}"}
    assert client.get(f"{API}/users/me", headers=h).status_code == 200
    # the old access token no longer works after rotation
    assert user.get(f"{API}/users/me").status_code == 401


def test_expired_access_token_rejected_but_refresh_restores(client, user):
    get_db().sessions.update_one({"_id": user.tokens["session_id"]},
                                 {"$set": {"access_expires_at": utcnow() - timedelta(seconds=1)}})
    r = user.get(f"{API}/users/me")
    assert r.status_code == 401 and r.json()["error"]["code"] == "session_expired"
    assert client.post(f"{API}/auth/refresh", json={"refresh_token": user.tokens["refresh_token"]}).status_code == 200


def test_expired_refresh_token_rejected(client, user):
    get_db().sessions.update_one({"_id": user.tokens["session_id"]},
                                 {"$set": {"refresh_expires_at": utcnow() - timedelta(seconds=1)}})
    assert client.post(f"{API}/auth/refresh", json={"refresh_token": user.tokens["refresh_token"]}).status_code == 401


def test_sessions_list_revoke_one_and_others(client, mailbox):
    u = make_user(client, mailbox)
    t2 = client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD, "device_name": "Pixel"}).json()
    t3 = client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD, "device_name": "iPhone"}).json()
    sessions = u.get(f"{API}/auth/sessions").json()
    assert len(sessions) == 3 and sum(s["current"] for s in sessions) == 1
    assert all("hash" not in k for s in sessions for k in s)
    assert u.delete(f"{API}/auth/sessions/{t2['session_id']}").status_code == 204
    assert client.get(f"{API}/users/me", headers={"Authorization": f"Bearer {t2['access_token']}"}).status_code == 401
    assert u.delete(f"{API}/auth/sessions").status_code == 200
    assert client.get(f"{API}/users/me", headers={"Authorization": f"Bearer {t3['access_token']}"}).status_code == 401
    assert u.get(f"{API}/users/me").status_code == 200  # current session survives


def test_change_password_revokes_other_sessions(client, mailbox):
    u = make_user(client, mailbox)
    other = client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD}).json()
    r = u.post(f"{API}/auth/change-password", {"current_password": "wrong-password-1", "new_password": "Another-Pass-99"})
    assert r.status_code == 401
    r = u.post(f"{API}/auth/change-password", {"current_password": PASSWORD, "new_password": "Another-Pass-99"})
    assert r.status_code == 200
    assert u.get(f"{API}/users/me").status_code == 200
    assert client.get(f"{API}/users/me", headers={"Authorization": f"Bearer {other['access_token']}"}).status_code == 401


def test_reauthenticate(client, user):
    assert user.post(f"{API}/auth/reauthenticate", {"password": "nope-nope-nope"}).status_code == 401
    r = user.post(f"{API}/auth/reauthenticate", {"password": PASSWORD})
    assert r.status_code == 200 and r.json()["valid_for_seconds"] > 0


def test_security_headers_and_request_id(client):
    r = client.get(f"{API}/health")
    assert r.status_code == 200
    assert r.headers["X-Content-Type-Options"] == "nosniff"
    assert r.headers["X-Frame-Options"] == "DENY"
    assert r.headers["Cache-Control"] == "no-store"
    assert r.headers["X-Request-ID"]


def test_request_size_limit(client):
    r = client.post(f"{API}/auth/login", content=b"x" * 1_100_000, headers={"Content-Type": "application/json"})
    assert r.status_code == 413
