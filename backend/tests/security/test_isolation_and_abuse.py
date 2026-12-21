"""Attempts to break user isolation, authentication and the ledger's integrity. All must fail."""

from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

from app.config import get_settings
from app.db import get_db
from app.main import app
from tests.conftest import PASSWORD, expense, key, make_user

API = "/api/v1"


def test_protected_endpoints_require_auth(client):
    for method, url in (("get", "/users/me"), ("get", "/users/me/preferences"), ("get", "/accounts"),
                        ("get", "/transactions"), ("post", "/transactions"), ("get", "/categories"),
                        ("get", "/auth/sessions"), ("get", "/users/me/export"), ("get", "/recurring"),
                        ("post", "/users/me/deletion-request"), ("get", "/transactions/summary")):
        r = getattr(client, method)(API + url)
        assert r.status_code == 401, url
        r = getattr(client, method)(API + url, headers={"Authorization": "Bearer at_forged_token_value"})
        assert r.status_code == 401, url
    assert client.get(f"{API}/users/me", headers={"Authorization": "Basic abc"}).status_code == 401


def test_cross_user_access_is_indistinguishable_from_not_found(user, other_user):
    acc_b = other_user.post(f"{API}/accounts", {"name": "B savings", "type": "savings_bank"}).json()
    cat_b = other_user.post(f"{API}/categories", {"kind": "expense", "name": "B secret"}).json()
    pm_b = other_user.post(f"{API}/payment-methods", {"name": "B card", "kind": "credit_card"}).json()
    t_b = expense(other_user, "777.00", merchant="B merchant")
    rule_b = other_user.post(f"{API}/recurring", {"type": "expense", "amount": "1", "title": "B rule",
                                                  "frequency": "monthly", "start_date": "2030-01-01"}, key=key()).json()
    sess_b = other_user.tokens["session_id"]

    # read
    for url in (f"/accounts/{acc_b['id']}", f"/categories/{cat_b['id']}", f"/transactions/{t_b['id']}",
                f"/transactions/{t_b['id']}/audit", f"/transactions/{t_b['id']}/refunds", f"/recurring/{rule_b['id']}",
                f"/refunds/{t_b['id']}", f"/transfers/{t_b['id']}"):
        assert user.get(API + url).status_code == 404, url
    # modify
    assert user.patch(f"{API}/accounts/{acc_b['id']}", {"name": "pwned"}).status_code == 404
    assert user.post(f"{API}/accounts/{acc_b['id']}/deactivate").status_code == 404
    assert user.patch(f"{API}/categories/{cat_b['id']}", {"name": "pwned"}).status_code == 404
    assert user.post(f"{API}/categories/{cat_b['id']}/archive").status_code == 404
    assert user.patch(f"{API}/payment-methods/{pm_b['id']}", {"name": "pwned"}).status_code == 404
    assert user.patch(f"{API}/transactions/{t_b['id']}", {"version": 1, "amount": "1"}).status_code == 404
    assert user.delete(f"{API}/transactions/{t_b['id']}", params={"version": 1, "confirm": "true"}).status_code == 404
    assert user.patch(f"{API}/recurring/{rule_b['id']}", {"version": 1, "amount": "9"}).status_code == 404
    assert user.post(f"{API}/recurring/{rule_b['id']}/deactivate").status_code == 404
    assert user.delete(f"{API}/auth/sessions/{sess_b}").status_code == 404
    # use B's resources inside A's transactions
    for body in ({"account_id": acc_b["id"]}, {"category_id": cat_b["id"]}, {"payment_method_id": pm_b["id"]}):
        r = user.post(f"{API}/transactions", {"type": "expense", "amount": "1", **body}, key=key())
        assert r.status_code == 404, body
    assert user.post(f"{API}/refunds", {"amount": "1", "refund_of_id": t_b["id"]}, key=key()).status_code == 404
    my_acc = user.post(f"{API}/accounts", {"name": "Mine", "type": "cash"}).json()
    r = user.post(f"{API}/transfers", {"amount": "1", "from_account_id": my_acc["id"], "to_account_id": acc_b["id"]}, key=key())
    assert r.status_code == 404
    assert user.post(f"{API}/payment-methods", {"name": "x", "kind": "upi", "account_id": acc_b["id"]}).status_code == 404
    # lists never include B's data
    assert all(a["id"] != acc_b["id"] for a in user.get(f"{API}/accounts").json())
    assert all(c["id"] != cat_b["id"] for c in user.get(f"{API}/categories").json())
    assert user.get(f"{API}/transactions", params={"q": "B merchant"}).json()["items"] == []
    assert user.get(f"{API}/transactions", params={"account_id": acc_b["id"]}).json()["items"] == []
    # B's data is intact
    assert other_user.get(f"{API}/transactions/{t_b['id']}").json()["transaction"]["amount_minor"] == 77700
    assert other_user.get(f"{API}/auth/sessions").status_code == 200


def test_user_id_manipulation_is_rejected(user, other_user):
    b_id = other_user.get(f"{API}/users/me").json()["id"]
    r = user.post(f"{API}/transactions", {"type": "expense", "amount": "1", "user_id": b_id}, key=key())
    assert r.status_code == 422
    r = user.post(f"{API}/accounts", {"name": "x", "type": "cash", "user_id": b_id})
    assert r.status_code == 422
    assert user.patch(f"{API}/users/me", {"id": b_id}).status_code == 422
    assert get_db().transactions.count_documents({"user_id": b_id}) == 0


def test_privilege_and_protected_fields(user):
    t = expense(user, "10.00")
    for body in ({"version": 1, "is_deleted": True}, {"version": 1, "refunded_minor": 0},
                 {"version": 1, "source": "ai_agent"}, {"version": 1, "user_id": "x"}, {"version": 1, "created_at": "x"},
                 {"version": 1, "invoice_ref": "INV-1"}):
        assert user.patch(f"{API}/transactions/{t['id']}", body).status_code == 422, body
    assert user.patch(f"{API}/users/me", {"status": "active"}).status_code == 422
    assert user.patch(f"{API}/categories/sys-exp-other", {"name": "x"}).status_code == 403


def test_nosql_injection_payloads_rejected(client, user):
    r = client.post(f"{API}/auth/login", json={"email": {"$ne": ""}, "password": {"$ne": ""}})
    assert r.status_code == 422
    r = client.post(f"{API}/auth/login", json={"email": "a@example.com", "password": ["x"]})
    assert r.status_code == 422
    r = user.post(f"{API}/transactions", {"type": "expense", "amount": "1", "category_id": {"$gt": ""}}, key=key())
    assert r.status_code == 422
    assert user.get(f"{API}/transactions/{{\"$ne\":1}}").status_code == 404
    r = user.patch(f"{API}/users/me", {"display_name": "<img src=x onerror=alert(1)>"})
    assert r.status_code == 200 and r.json()["display_name"] == "<img src=x onerror=alert(1)>"  # stored as inert text
    r = user.patch(f"{API}/users/me/preferences", {"timezone": "'; db.dropDatabase(); //"})
    assert r.status_code == 422


def test_revoked_session_cannot_be_used_or_refreshed(client, mailbox):
    u = make_user(client, mailbox)
    other = client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD}).json()
    u.delete(f"{API}/auth/sessions/{other['session_id']}")
    assert client.get(f"{API}/users/me", headers={"Authorization": f"Bearer {other['access_token']}"}).status_code == 401
    assert client.post(f"{API}/auth/refresh", json={"refresh_token": other["refresh_token"]}).status_code == 401


def test_refresh_token_reuse_revokes_session(client, user):
    from datetime import timedelta

    from app.core.util import utcnow

    old = user.tokens["refresh_token"]
    new = client.post(f"{API}/auth/refresh", json={"refresh_token": old}).json()
    # Within the grace window a replay is rejected but doesn't kill the session
    r = client.post(f"{API}/auth/refresh", json={"refresh_token": old})
    assert r.status_code == 401 and r.json()["error"]["code"] == "refresh_superseded"
    assert client.get(f"{API}/users/me", headers={"Authorization": f"Bearer {new['access_token']}"}).status_code == 200
    # After the grace window, replaying the stolen old token revokes the whole session
    get_db().sessions.update_one({"_id": new["session_id"]}, {"$set": {"refresh_rotated_at": utcnow() - timedelta(minutes=5)}})
    assert client.post(f"{API}/auth/refresh", json={"refresh_token": old}).status_code == 401
    assert client.get(f"{API}/users/me", headers={"Authorization": f"Bearer {new['access_token']}"}).status_code == 401
    assert client.post(f"{API}/auth/refresh", json={"refresh_token": new["refresh_token"]}).status_code == 401


def test_concurrent_refresh_only_one_wins(client, user):
    tok = user.tokens["refresh_token"]

    def go(_):
        with TestClient(app) as c:
            return c.post(f"{API}/auth/refresh", json={"refresh_token": tok}).status_code

    with ThreadPoolExecutor(5) as ex:
        codes = list(ex.map(go, range(5)))
    assert codes.count(200) == 1 and codes.count(401) == 4


def test_session_fixation_not_possible(client, mailbox):
    u = make_user(client, mailbox)
    # A client-chosen token is never accepted; each login mints a fresh, different session.
    t2 = client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD}).json()
    assert t2["session_id"] != u.tokens["session_id"] and t2["access_token"] != u.tokens["access_token"]
    r = client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD, "session_id": "attacker"})
    assert r.status_code == 422


def test_brute_force_login_is_rate_limited_uniformly(client, mailbox):
    s = get_settings()
    u = make_user(client, mailbox)
    for email in (u.email, "does-not-exist-xyz@example.com"):
        codes = [client.post(f"{API}/auth/login", json={"email": email, "password": f"wrong-{i}-password"}).status_code
                 for i in range(s.login_max_failures_per_identity + 2)]
        assert codes[: s.login_max_failures_per_identity] == [401] * s.login_max_failures_per_identity
        assert codes[-1] == 429
    # even the right password is refused while locked
    r = client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD})
    assert r.status_code == 429 and "Retry-After" in r.headers


def test_per_ip_rate_limit(client):
    s = get_settings()
    old = s.auth_requests_per_ip_per_minute
    s.auth_requests_per_ip_per_minute = 3
    try:
        codes = [client.post(f"{API}/auth/forgot-password", json={"email": f"x{i}@example.com"}).status_code
                 for i in range(5)]
    finally:
        s.auth_requests_per_ip_per_minute = old
    assert 429 in codes


def test_unauthorized_account_deletion(client, user, other_user):
    r = client.post(f"{API}/users/me/deletion-request", json={"password": PASSWORD})
    assert r.status_code == 401
    r = user.post(f"{API}/users/me/deletion-request/confirm", {"confirmation_token": "x" * 40,
                                                              "confirm_phrase": "DELETE MY ACCOUNT"})
    assert r.status_code == 400
    assert other_user.get(f"{API}/users/me").status_code == 200


def test_concurrent_idempotent_creates_make_one_row(user):
    k = key()
    body = {"type": "expense", "amount": "10.00", "title": "Double tap"}

    def go(_):
        with TestClient(app) as c:
            return c.post(f"{API}/transactions", json=body, headers={**user.h, "Idempotency-Key": k}).status_code

    with ThreadPoolExecutor(6) as ex:
        codes = list(ex.map(go, range(6)))
    assert codes.count(201) == 1 and all(c in (200, 201) for c in codes), codes
    assert get_db().transactions.count_documents({"idempotency_key": k}) == 1


def test_concurrent_edits_never_silently_overwrite(user):
    t = expense(user, "10.00")

    def go(i):
        with TestClient(app) as c:
            return c.patch(f"{API}/transactions/{t['id']}", json={"version": 1, "amount": f"{20 + i}.00"},
                           headers=user.h).status_code

    with ThreadPoolExecutor(5) as ex:
        codes = list(ex.map(go, range(5)))
    assert codes.count(200) == 1 and codes.count(409) == 4, codes
    final = user.get(f"{API}/transactions/{t['id']}").json()["transaction"]
    assert final["version"] == 2


def test_concurrent_refunds_cannot_exceed_original(user):
    e = expense(user, "100.00")

    def go(_):
        with TestClient(app) as c:
            return c.post(f"{API}/refunds", json={"amount": "40.00", "refund_of_id": e["id"]},
                          headers={**user.h, "Idempotency-Key": key()}).status_code

    with ThreadPoolExecutor(5) as ex:
        codes = list(ex.map(go, range(5)))
    assert codes.count(201) == 2, codes
    doc = get_db().transactions.find_one({"_id": e["id"]})
    assert doc["refunded_minor"] == 8000
    live = get_db().transactions.count_documents({"refund_of_id": e["id"], "is_deleted": False})
    assert live == 2


def test_audit_history_is_owner_only_and_read_only(client, user, other_user):
    t = expense(user, "10.00")
    assert other_user.get(f"{API}/transactions/{t['id']}/audit").status_code == 404
    assert user.client.post(f"{API}/transactions/{t['id']}/audit", headers=user.h).status_code == 405
    assert user.client.delete(f"{API}/transactions/{t['id']}/audit", headers=user.h).status_code == 405


def test_errors_never_leak_internals(user):
    r = user.post(f"{API}/transactions", {"type": "expense", "amount": "1"}, key="short")
    assert r.status_code == 422
    body = r.text.lower()
    for leak in ("traceback", "pymongo", "file \"", "mongodb+srv"):
        assert leak not in body
    assert set(r.json()["error"]) == {"code", "message", "details", "request_id"}
