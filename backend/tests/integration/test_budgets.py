"""Budgets: CRUD, spent/remaining maths from the real ledger, thresholds, conflicts, export and deletion."""

from __future__ import annotations

import json
from datetime import datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from app.core.util import utcnow
from app.db import get_db
from tests.conftest import PASSWORD, User, expense, key, make_user

API = "/api/v1"
FOOD, SHOP, GROC = "sys-exp-food-dining", "sys-exp-shopping", "sys-exp-groceries"


def budget(u: User, amount: str, **extra: Any) -> dict[str, Any]:
    r = u.post(f"{API}/budgets", {"amount": amount, **extra})
    assert r.status_code == 201, r.text
    return r.json()


def overview(u: User, **params: Any) -> dict[str, Any]:
    r = u.get(f"{API}/budgets", params=params)
    assert r.status_code == 200, r.text
    return r.json()


def last_month_iso() -> tuple[str, str]:
    """(an occurred_at in the previous local month, that month as YYYY-MM) for Asia/Kolkata users."""
    today = utcnow().astimezone(ZoneInfo("Asia/Kolkata")).date()
    d = today.replace(day=1) - timedelta(days=1)
    return f"{d.replace(day=15).isoformat()}T12:00:00+05:30", f"{d.year:04d}-{d.month:02d}"


def test_create_list_update_delete(user: User) -> None:
    empty = overview(user)
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    assert empty["month"] == f"{today.year:04d}-{today.month:02d}" and empty["currency"] == "INR"
    assert empty["overall"] is None and empty["categories"] == [] and empty["total_spent_minor"] == 0
    assert empty["date_from"] == today.replace(day=1).isoformat()

    overall = budget(user, "20000")
    assert overall["category"] is None and overall["amount_minor"] == 2000000 and overall["amount"] == "20000.00"
    assert overall["currency"] == "INR" and overall["version"] == 1 and overall["status"] == "ok"
    assert overall["spent_minor"] == 0 and overall["remaining_minor"] == 2000000 and overall["percent_used"] == "0.0"

    food = budget(user, "5000.00", category_id=FOOD)
    assert food["category"] == {"id": FOOD, "name": "Food & Dining", "color": "#E8590C", "icon": "utensils"}

    r = user.patch(f"{API}/budgets/{food['id']}", {"amount": "6000", "version": 1})
    assert r.status_code == 200, r.text
    assert r.json()["amount_minor"] == 600000 and r.json()["version"] == 2

    o = overview(user)
    assert o["overall"]["id"] == overall["id"] and [c["id"] for c in o["categories"]] == [food["id"]]

    assert user.delete(f"{API}/budgets/{food['id']}", params={"version": 2}).status_code == 204
    assert overview(user)["categories"] == []
    assert user.delete(f"{API}/budgets/{food['id']}", params={"version": 2}).status_code == 404

    events = {e["event_type"] for e in get_db().audit_events.find({"metadata.budget_id": food["id"]})}
    assert events == {"budget.created", "budget.updated", "budget.deleted"}


def test_spent_follows_ledger_rules(user: User) -> None:
    o_budget = budget(user, "1000")
    f_budget = budget(user, "500", category_id=FOOD)
    budget(user, "100", category_id=SHOP)
    e1 = expense(user, "300.00", category_id=FOOD)
    expense(user, "200.00", category_id=SHOP)
    # a refund with no category of its own counts against the category of the expense it refunds
    r = user.post(f"{API}/refunds", {"amount": "50.00", "refund_of_id": e1["id"]}, key=key())
    assert r.status_code == 201, r.text
    # excluded: other currency, other month, deleted, pending, income
    expense(user, "999.00", category_id=FOOD, currency="USD")
    when, prev_month = last_month_iso()
    expense(user, "777.00", category_id=FOOD, occurred_at=when)
    gone = expense(user, "111.00", category_id=FOOD)
    assert user.delete(f"{API}/transactions/{gone['id']}", params={"version": 1, "confirm": "true"}).status_code == 200
    expense(user, "222.00", category_id=FOOD, status="pending")
    assert user.post(f"{API}/transactions", {"type": "income", "amount": "5000", "category_id": "sys-inc-salary"},
                     key=key()).status_code == 201

    o = overview(user)
    summary = user.get(f"{API}/transactions/summary",
                       params={"date_from": o["date_from"], "date_to": o["date_to"]}).json()
    assert o["total_spent_minor"] == summary["net_spending_minor"] == 45000  # 300 + 200 - 50
    assert o["overall"]["spent_minor"] == 45000 and o["overall"]["remaining_minor"] == 55000
    assert o["overall"]["percent_used"] == "45.0" and o["overall"]["status"] == "ok"
    by_id = {c["id"]: c for c in o["categories"]}
    food = by_id[f_budget["id"]]
    assert food["spent_minor"] == 25000 and food["percent_used"] == "50.0" and food["status"] == "ok"
    shop = next(c for c in o["categories"] if c["category"]["id"] == SHOP)
    assert shop["spent_minor"] == 20000 and shop["remaining_minor"] == -10000 and shop["status"] == "over"
    assert [c["category"]["id"] for c in o["categories"]] == [SHOP, FOOD]  # most used first
    assert o["overall"]["id"] == o_budget["id"]

    # other month / other currency
    prev = overview(user, month=prev_month)
    assert prev["month"] == prev_month and prev["total_spent_minor"] == 77700
    assert prev["overall"]["spent_minor"] == 77700 and prev["overall"]["status"] == "ok"
    assert next(c for c in prev["categories"] if c["category"]["id"] == FOOD)["status"] == "over"  # 777 of 500
    usd = overview(user, currency="USD")
    assert usd["currency"] == "USD" and usd["overall"] is None and usd["total_spent_minor"] == 99900
    usd_b = budget(user, "1000", currency="usd", category_id=FOOD)
    assert usd_b["currency"] == "USD" and usd_b["spent_minor"] == 99900 and usd_b["status"] == "warning"


def test_warning_and_over_thresholds_and_post_returns_current_status(user: User) -> None:
    expense(user, "80.00", category_id=GROC)
    b = budget(user, "100", category_id=GROC)
    assert b["spent_minor"] == 8000 and b["status"] == "warning" and b["percent_used"] == "80.0"
    r = user.patch(f"{API}/budgets/{b['id']}", {"amount": "80.01", "version": 1})
    assert r.json()["status"] == "warning" and r.json()["percent_used"] == "100.0"
    r = user.patch(f"{API}/budgets/{b['id']}", {"amount": "79.99", "version": 2})
    assert r.json()["status"] == "over" and r.json()["remaining_minor"] == -1
    r = user.patch(f"{API}/budgets/{b['id']}", {"amount": "100.01", "version": 3})
    assert r.json()["status"] == "ok"


def test_duplicates_version_conflicts_and_validation(user: User) -> None:
    b = budget(user, "100", category_id=FOOD)
    r = user.post(f"{API}/budgets", {"amount": "200", "category_id": FOOD})
    assert r.status_code == 409 and r.json()["error"]["code"] == "budget_exists"
    budget(user, "200", category_id=FOOD, currency="USD")  # other currency is a different budget
    budget(user, "300")
    r = user.post(f"{API}/budgets", {"amount": "300", "category_id": None})
    assert r.status_code == 409 and r.json()["error"]["code"] == "budget_exists"

    assert user.patch(f"{API}/budgets/{b['id']}", {"amount": "150", "version": 1}).status_code == 200
    r = user.patch(f"{API}/budgets/{b['id']}", {"amount": "175", "version": 1})
    assert r.status_code == 409 and r.json()["error"]["code"] == "version_conflict"
    r = user.delete(f"{API}/budgets/{b['id']}", params={"version": 1})
    assert r.status_code == 409 and r.json()["error"]["code"] == "version_conflict"

    for bad in ({"amount": "0"}, {"amount": "-5"}, {"amount": 100}, {"amount": "12.345"}, {"amount": "1e3"},
                {"amount": "10", "currency": "XYZ"}, {"amount": "10", "user_id": "x"}, {}):
        assert user.post(f"{API}/budgets", bad).status_code == 422, bad
    r = user.post(f"{API}/budgets", {"amount": "10", "category_id": "sys-inc-salary"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "category_kind_mismatch"
    assert user.post(f"{API}/budgets", {"amount": "10", "category_id": "nope"}).status_code == 404
    assert user.patch(f"{API}/budgets/{b['id']}", {"amount": "10"}).status_code == 422  # version required
    assert user.patch(f"{API}/budgets/{b['id']}", {"amount": "10", "version": 2, "currency": "USD"}).status_code == 422
    for month in ("2026-13", "2026-1", "26-01", "1999-12", "abc"):
        assert user.get(f"{API}/budgets", params={"month": month}).status_code == 422, month
    assert user.get(f"{API}/budgets", params={"currency": "XYZ"}).status_code == 422


def test_archived_and_custom_categories(user: User) -> None:
    cat = user.post(f"{API}/categories", {"name": "Gym", "kind": "expense"}).json()
    b = budget(user, "1500", category_id=cat["id"])
    assert b["category"]["name"] == "Gym"
    other = user.post(f"{API}/categories", {"name": "Old", "kind": "expense"}).json()
    assert user.post(f"{API}/categories/{other['id']}/archive").status_code == 200
    r = user.post(f"{API}/budgets", {"amount": "10", "category_id": other["id"]})
    assert r.status_code == 422 and r.json()["error"]["code"] == "category_archived"


def test_export_includes_and_account_deletion_removes_budgets(client: Any, mailbox: Any) -> None:
    u = make_user(client, mailbox)
    b = budget(u, "2500", category_id=FOOD)
    r = u.get(f"{API}/users/me/export")
    assert r.status_code == 200, r.text
    rows = json.loads(r.content)["sections"]["budgets"]
    assert [x["_id"] if "_id" in x else x["id"] for x in rows] == [b["id"]] and rows[0]["amount_minor"] == 250000

    user_id = u.get(f"{API}/users/me").json()["id"]
    req = u.post(f"{API}/users/me/deletion-request", {"password": PASSWORD}).json()
    r = u.post(f"{API}/users/me/deletion-request/confirm", {"confirmation_token": req["confirmation_token"],
                                                           "confirm_phrase": "DELETE MY ACCOUNT"})
    assert r.status_code == 200, r.text
    assert r.json()["deleted_records"]["budgets.budgets"] == 1
    assert get_db().budgets.count_documents({"user_id": user_id}) == 0
