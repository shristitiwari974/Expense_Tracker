import json
from datetime import timedelta

from app.core.util import utcnow
from app.db import get_db
from tests.conftest import PASSWORD, expense, key, make_user

API = "/api/v1"


def test_profile_get_and_update(user):
    r = user.patch(f"{API}/users/me", {"display_name": "  Asha K  ", "full_name": "Asha Kumari", "onboarding_completed": True})
    assert r.status_code == 200
    body = r.json()
    assert body["display_name"] == "Asha K" and body["full_name"] == "Asha Kumari" and body["onboarding_completed"]
    # protected fields can't be written
    for bad in ({"email": "x@example.com"}, {"id": "other"}, {"email_verified": False}, {"status": "disabled"}):
        assert user.patch(f"{API}/users/me", bad).status_code == 422


def test_preferences_defaults_and_partial_update(user):
    prefs = user.get(f"{API}/users/me/preferences").json()
    assert prefs["currency"] == "INR" and prefs["timezone"] == "Asia/Kolkata"
    assert prefs["notifications"]["security_alerts_email"] is True
    r = user.patch(f"{API}/users/me/preferences", {"ui_language": "hi", "input_languages": ["hi", "hinglish", "en"],
                                                   "notifications": {"weekly_summary_email": True},
                                                   "privacy": {"hide_amounts_on_home": True}})
    assert r.status_code == 200
    p = r.json()
    assert p["ui_language"] == "hi" and p["input_languages"] == ["hi", "hinglish", "en"]
    assert p["notifications"]["weekly_summary_email"] is True and p["notifications"]["security_alerts_email"] is True
    assert p["privacy"]["hide_amounts_on_home"] is True and p["privacy"]["analytics_opt_in"] is False
    assert user.patch(f"{API}/users/me/preferences", {"notifications": {"security_alerts_email": False}}).status_code == 422
    # persisted
    assert user.get(f"{API}/users/me/preferences").json()["ui_language"] == "hi"


def test_account_lifecycle_and_default(user):
    r = user.post(f"{API}/accounts", {"name": "HDFC Savings", "type": "savings_bank", "last4": "1234"})
    assert r.status_code == 201
    a1 = r.json()
    assert a1["is_default"] is True and a1["currency"] == "INR"  # first account becomes default
    a2 = user.post(f"{API}/accounts", {"name": "Paytm", "type": "digital_wallet", "is_default": True}).json()
    accts = {a["id"]: a for a in user.get(f"{API}/accounts").json()}
    assert accts[a2["id"]]["is_default"] and not accts[a1["id"]]["is_default"]
    # duplicate name (case-insensitive)
    assert user.post(f"{API}/accounts", {"name": "hdfc  savings", "type": "cash"}).status_code == 409
    # custom requires label
    assert user.post(f"{API}/accounts", {"name": "Chit fund", "type": "custom"}).status_code == 422
    assert user.post(f"{API}/accounts", {"name": "Chit fund", "type": "custom", "custom_type_label": "Chit"}).status_code == 201
    # rename + version check
    r = user.patch(f"{API}/accounts/{a1['id']}", {"name": "HDFC", "version": a1["version"]})
    assert r.status_code == 200 and r.json()["name"] == "HDFC"
    assert user.patch(f"{API}/accounts/{a1['id']}", {"name": "Stale", "version": a1["version"]}).status_code == 409
    # deactivate default -> no longer default; can't be made default while inactive
    r = user.post(f"{API}/accounts/{a2['id']}/deactivate")
    assert r.status_code == 200 and not r.json()["is_active"] and not r.json()["is_default"]
    assert user.patch(f"{API}/accounts/{a2['id']}", {"is_default": True}).status_code == 409
    assert user.post(f"{API}/accounts/{a2['id']}/reactivate").json()["is_active"]
    active_only = user.get(f"{API}/accounts", params={"include_inactive": "false"}).json()
    assert all(a["is_active"] for a in active_only)
    assert user.post(f"{API}/accounts", {"name": "X", "type": "bank"}).status_code == 422
    assert user.post(f"{API}/accounts", {"name": "Y", "type": "cash", "user_id": "x"}).status_code == 422


def test_account_currency_locked_once_used(user):
    acc = user.post(f"{API}/accounts", {"name": "Card", "type": "credit_card"}).json()
    assert user.patch(f"{API}/accounts/{acc['id']}", {"currency": "USD"}).status_code == 200
    user.patch(f"{API}/accounts/{acc['id']}", {"currency": "INR"})
    expense(user, account_id=acc["id"])
    r = user.patch(f"{API}/accounts/{acc['id']}", {"currency": "USD"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "account_in_use"


def test_data_export_requires_recent_auth_and_contains_everything(client, user):
    expense(user, "99.00", merchant="Chai Point")
    get_db().sessions.update_one({"_id": user.tokens["session_id"]},
                                 {"$set": {"reauthenticated_at": utcnow() - timedelta(hours=1)}})
    r = user.get(f"{API}/users/me/export")
    assert r.status_code == 403 and r.json()["error"]["code"] == "reauthentication_required"
    user.post(f"{API}/auth/reauthenticate", {"password": PASSWORD})
    r = user.get(f"{API}/users/me/export")
    assert r.status_code == 200
    data = json.loads(r.content)
    s = data["sections"]
    for section in ("user", "sessions", "security_events", "financial_accounts", "transactions", "transaction_audit",
                    "categories", "payment_methods", "recurring_rules"):
        assert section in s
    assert s["user"][0]["email"] == user.email
    assert s["transactions"][0]["merchant"] == "Chai Point"
    text = r.text
    for secret in ("password_hash", "access_hash", "refresh_hash", "token_hash", user.tokens["access_token"]):
        assert secret not in text


def test_account_deletion_requires_password_and_phrase_and_deletes_everything(client, mailbox):
    u = make_user(client, mailbox)
    acc = u.post(f"{API}/accounts", {"name": "Cash", "type": "cash"}).json()
    expense(u, account_id=acc["id"])
    user_id = u.get(f"{API}/users/me").json()["id"]
    assert u.post(f"{API}/users/me/deletion-request", {"password": "wrong-password"}).status_code == 401
    req = u.post(f"{API}/users/me/deletion-request", {"password": PASSWORD}).json()
    assert req["confirm_phrase"] == "DELETE MY ACCOUNT" and "backup" in req["retention_notice"].lower()
    r = u.post(f"{API}/users/me/deletion-request/confirm", {"confirmation_token": req["confirmation_token"],
                                                           "confirm_phrase": "delete"})
    assert r.status_code == 422
    assert get_db().users.find_one({"_id": user_id}) is not None
    r = u.post(f"{API}/users/me/deletion-request/confirm", {"confirmation_token": req["confirmation_token"],
                                                           "confirm_phrase": "DELETE MY ACCOUNT"})
    assert r.status_code == 200, r.text
    receipt = r.json()
    assert receipt["deleted_records"]["ledger.transactions"] == 1
    db = get_db()
    for coll in ("sessions", "financial_accounts", "transactions", "transaction_audit", "one_time_tokens", "audit_events"):
        assert db[coll].count_documents({"user_id": user_id}) == 0, coll
    assert db.users.find_one({"_id": user_id}) is None
    assert u.get(f"{API}/users/me").status_code == 401
    assert client.post(f"{API}/auth/login", json={"email": u.email, "password": PASSWORD}).status_code == 401


def test_deletion_token_from_other_user_cannot_delete(client, mailbox):
    a, b = make_user(client, mailbox), make_user(client, mailbox)
    token_b = b.post(f"{API}/users/me/deletion-request", {"password": PASSWORD}).json()["confirmation_token"]
    r = a.post(f"{API}/users/me/deletion-request/confirm", {"confirmation_token": token_b,
                                                           "confirm_phrase": "DELETE MY ACCOUNT"})
    assert r.status_code == 400
    assert a.get(f"{API}/users/me").status_code == 200 and b.get(f"{API}/users/me").status_code == 200


def test_unknown_routes_and_methods(user):
    assert user.get(f"{API}/nope").status_code == 404
    assert user.delete(f"{API}/accounts").status_code == 405
    _ = key()
