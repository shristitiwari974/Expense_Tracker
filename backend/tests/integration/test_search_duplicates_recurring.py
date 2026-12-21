from datetime import date, timedelta

from app.db import get_db
from app.ledger.recurring import post_all_due
from tests.conftest import expense, key

API = "/api/v1"


def _seed(user, accounts):
    s, w = accounts["Savings"]["id"], accounts["Wallet"]["id"]
    rows = [
        ("expense", "120.00", "Swiggy", "sys-exp-food-dining", s, "2026-11-01T10:00:00+05:30", ["work"]),
        ("expense", "80.00", "Zomato", "sys-exp-food-dining", w, "2026-11-02T10:00:00+05:30", []),
        ("expense", "2500.00", "BigBasket", "sys-exp-groceries", s, "2026-11-03T10:00:00+05:30", ["home"]),
        ("income", "50000.00", "Acme Corp", "sys-inc-salary", s, "2026-11-05T10:00:00+05:30", []),
        ("expense", "999.00", "Netflix", "sys-exp-subscriptions", w, "2026-11-10T10:00:00+05:30", ["home"]),
    ]
    ids = []
    for t, amt, merchant, cat, acc, at, tags in rows:
        r = user.post(f"{API}/transactions", {"type": t, "amount": amt, "merchant": merchant, "category_id": cat,
                                              "account_id": acc, "occurred_at": at, "tags": tags,
                                              "notes": "biryani party" if merchant == "Swiggy" else None}, key=key())
        assert r.status_code == 201, r.text
        ids.append(r.json()["transaction"]["id"])
    return ids


def test_search_filters_combined_and_sorting(user, accounts):
    _seed(user, accounts)
    get = lambda **p: user.get(f"{API}/transactions", params=p).json()["items"]  # noqa: E731
    assert [t["merchant"] for t in get(q="BIRYANI")] == ["Swiggy"]  # notes, case-insensitive
    assert [t["merchant"] for t in get(q="swig")] == ["Swiggy"]  # substring
    assert {t["merchant"] for t in get(category_id="sys-exp-food-dining")} == {"Swiggy", "Zomato"}
    assert {t["merchant"] for t in get(type="income")} == {"Acme Corp"}
    assert {t["merchant"] for t in get(tag="home")} == {"BigBasket", "Netflix"}
    assert {t["merchant"] for t in get(min_amount="100", max_amount="1000", type="expense")} == {"Swiggy", "Netflix"}
    assert {t["merchant"] for t in get(account_id=accounts["Wallet"]["id"], tag="home")} == {"Netflix"}
    assert {t["merchant"] for t in get(date_from="2026-11-02", date_to="2026-11-03")} == {"Zomato", "BigBasket"}
    assert [t["merchant"] for t in get(merchant="netflix")] == ["Netflix"]
    assert [t["merchant"] for t in get(sort="amount_desc")][:2] == ["Acme Corp", "BigBasket"]
    assert [t["merchant"] for t in get(sort="date_asc")][0] == "Swiggy"
    assert get(q="nothing-matches-this") == []


def test_keyset_pagination_is_stable_and_complete(user):
    at = "2026-10-01T09:00:00+05:30"  # identical timestamps -> tie broken by id
    created = {expense(user, "1.00", title=f"t{i}", occurred_at=at)["id"] for i in range(7)}
    seen, cursor, pages = [], None, 0
    while True:
        params = {"limit": 3, **({"cursor": cursor} if cursor else {})}
        page = user.get(f"{API}/transactions", params=params).json()
        seen += [t["id"] for t in page["items"]]
        pages += 1
        cursor = page["next_cursor"]
        if not cursor:
            break
    assert pages == 3 and len(seen) == len(set(seen)) == 7 and set(seen) == created
    assert user.get(f"{API}/transactions", params={"cursor": "garbage!!"}).status_code == 422
    assert user.get(f"{API}/transactions", params={"limit": 1000}).status_code == 422


def test_malicious_search_inputs_are_literal(user):
    expense(user, "1.00", title="a.b(c)*")
    for q in (".*", "$where", '{"$gt": ""}', "(a+)+$", "\\", "[", "a.b(c)*"):
        r = user.get(f"{API}/transactions", params={"q": q})
        assert r.status_code == 200
    assert len(user.get(f"{API}/transactions", params={"q": "a.b(c)*"}).json()["items"]) == 1
    assert user.get(f"{API}/transactions", params={"q": ".*"}).json()["items"] == []
    assert user.get(f"{API}/transactions", params={"type": "$ne"}).status_code == 422
    assert user.get(f"{API}/transactions", params={"sort": "password"}).status_code == 422


def test_duplicate_warnings_are_explainable_and_advisory(user, accounts):
    s = accounts["Savings"]["id"]
    body = {"type": "expense", "amount": "349.00", "merchant": "Uber", "account_id": s,
            "occurred_at": "2026-12-05T09:00:00+05:30"}
    first = user.post(f"{API}/transactions", body, key=key()).json()
    assert first["possible_duplicates"] == []
    preview = user.post(f"{API}/transactions/duplicate-check", {**body, "occurred_at": "2026-12-05T09:04:00+05:30"}).json()
    assert len(preview) == 1 and preview[0]["strength"] == "high"
    assert any("Same merchant" in r for r in preview[0]["reasons"])
    # the user can still save it (never auto-rejected)
    second = user.post(f"{API}/transactions", {**body, "occurred_at": "2026-12-05T09:04:00+05:30"}, key=key())
    assert second.status_code == 201
    assert second.json()["possible_duplicates"][0]["transaction"]["id"] == first["transaction"]["id"]
    # legitimate repeats are not flagged: different merchant, or a different day
    assert user.post(f"{API}/transactions/duplicate-check", {**body, "merchant": "Ola"}).json() == []
    assert user.post(f"{API}/transactions/duplicate-check", {**body, "occurred_at": "2026-12-07T09:00:00+05:30"}).json() == []
    assert user.post(f"{API}/transactions/duplicate-check", {**body, "amount": "349.01"}).json() == []


def test_summary_endpoint(user, accounts):
    _seed(user, accounts)
    s = user.get(f"{API}/transactions/summary", params={"date_from": "2026-11-01", "date_to": "2026-11-30"}).json()
    assert s["expense_total_minor"] == 12000 + 8000 + 250000 + 99900
    assert s["income_total_minor"] == 5000000
    assert s["net_cash_flow_minor"] == 5000000 - (12000 + 8000 + 250000 + 99900)
    assert "not an account balance" in s["note"]


def test_recurring_config_is_not_a_transaction_until_recorded(user, accounts):
    start = date.today() - timedelta(days=40)
    r = user.post(f"{API}/recurring", {"type": "expense", "amount": "15000", "title": "Rent", "frequency": "monthly",
                                       "category_id": "sys-exp-housing-rent", "account_id": accounts["Savings"]["id"],
                                       "start_date": start.isoformat()}, key=key())
    assert r.status_code == 201, r.text
    rule = r.json()
    assert rule["is_due"] is True and rule["next_occurrence_date"] == start.isoformat()
    assert get_db().transactions.count_documents({"recurring_id": rule["id"]}) == 0
    assert user.get(f"{API}/transactions", params={"q": "rent"}).json()["items"] == []
    r = user.post(f"{API}/recurring/{rule['id']}/record")
    assert r.status_code == 200, r.text
    out = r.json()
    assert out["transaction"]["source"] == "recurring" and out["transaction"]["amount_minor"] == 1500000
    assert out["recurring"]["last_posted_date"] == start.isoformat()
    assert out["recurring"]["next_occurrence_date"] > start.isoformat()
    # scheduler boundary catches up remaining due occurrences idempotently, never duplicating
    post_all_due()
    post_all_due()
    occ = list(get_db().transactions.find({"recurring_id": rule["id"]}, {"occurrence_date": 1}))
    dates = [o["occurrence_date"] for o in occ]
    assert len(dates) == len(set(dates)) and 1 <= len(dates) <= 3
    final = user.get(f"{API}/recurring/{rule['id']}").json()
    assert final["next_occurrence_date"] > date.today().isoformat()
    assert user.post(f"{API}/recurring/{rule['id']}/record").json()["error"]["code"] == "not_due"


def test_recurring_update_deactivate_skip(user):
    start = date.today() + timedelta(days=3)
    rule = user.post(f"{API}/recurring", {"type": "income", "amount": "1000", "title": "Pocket money",
                                          "frequency": "weekly", "start_date": start.isoformat()}, key=key()).json()
    assert rule["is_due"] is False
    r = user.patch(f"{API}/recurring/{rule['id']}", {"version": rule["version"], "amount": "1200", "interval": 2})
    assert r.status_code == 200 and r.json()["amount_minor"] == 120000 and r.json()["interval"] == 2
    assert user.patch(f"{API}/recurring/{rule['id']}", {"version": rule["version"], "amount": "1"}).status_code == 409
    skipped = user.post(f"{API}/recurring/{rule['id']}/skip").json()
    assert skipped["next_occurrence_date"] == (start + timedelta(weeks=2)).isoformat()
    assert user.post(f"{API}/recurring/{rule['id']}/deactivate").json()["is_active"] is False
    assert user.post(f"{API}/recurring/{rule['id']}/activate").json()["is_active"] is True
    bad = user.post(f"{API}/recurring", {"type": "income", "amount": "1", "title": "x", "frequency": "weekly",
                                         "start_date": start.isoformat(), "category_id": "sys-exp-other"}, key=key())
    assert bad.status_code == 409
