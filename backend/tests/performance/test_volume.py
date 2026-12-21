"""Volume / latency checks against the real database.

Seeds N transactions for one user (plus noise for another user) directly through bulk insert (the
API path is covered elsewhere), then times the API queries the mobile app makes. Results are
printed (run with -s) and asserted against generous budgets: the remote Atlas round-trip dominates
here, so these catch pathological plans (collection scans, unbounded reads), not micro-latency.
Index usage is verified with explain().
"""

import os
import random
import time
from datetime import timedelta

from fastapi.testclient import TestClient

from app.core.util import new_id, utcnow
from app.db import get_db
from app.ledger.search import build_filter
from app.main import app
from tests.conftest import make_user

API = "/api/v1"
N = int(os.environ.get("PERF_TXN_COUNT", "20000"))
MERCHANTS = ["Swiggy", "Zomato", "Uber", "Ola", "BigBasket", "Amazon", "Flipkart", "Netflix", "Jio", "Airtel",
             "DMart", "Starbucks", "Chai Point", "IRCTC", "Apollo Pharmacy"]
CATS = ["sys-exp-food-dining", "sys-exp-groceries", "sys-exp-shopping", "sys-exp-travel-transport",
        "sys-exp-bills-utilities", "sys-exp-subscriptions"]


def _seed(user_id: str, n: int) -> None:
    rnd = random.Random(7)
    now = utcnow()
    batch = []
    for i in range(n):
        m = rnd.choice(MERCHANTS)
        at = now - timedelta(minutes=rnd.randint(0, 60 * 24 * 365 * 2))
        batch.append({"_id": new_id(), "user_id": user_id, "type": "expense", "amount_minor": rnd.randint(100, 500000),
                      "currency": "INR", "title": None, "category_id": rnd.choice(CATS), "merchant": m,
                      "merchant_key": m.casefold(), "description": None, "occurred_at": at, "payment_method_id": None,
                      "account_id": None, "counter_account_id": None, "refund_of_id": None, "refunded_minor": 0,
                      "notes": f"note {i}", "tags": [], "attachment_ref": None, "status": "completed", "source": "import",
                      "is_deleted": False, "deleted_at": None, "search_text": f"{m} note {i}".casefold(),
                      "created_at": now, "updated_at": now, "version": 1})
        if len(batch) == 2000:
            get_db().transactions.insert_many(batch, ordered=False)
            batch = []
    if batch:
        get_db().transactions.insert_many(batch, ordered=False)


def _timed(u, params, runs=3):
    best = None
    for _ in range(runs):
        t0 = time.perf_counter()
        r = u.get(f"{API}/transactions", params=params)
        dt = (time.perf_counter() - t0) * 1000
        assert r.status_code == 200, r.text
        best = dt if best is None else min(best, dt)
    return best, r.json()


def test_large_history_queries(client, mailbox):
    u = make_user(client, mailbox)
    noise = make_user(client, mailbox)
    uid = u.get(f"{API}/users/me").json()["id"]
    t0 = time.perf_counter()
    _seed(uid, N)
    _seed(noise.get(f"{API}/users/me").json()["id"], N // 4)
    seed_s = time.perf_counter() - t0
    cases = {
        "list_latest": {"limit": 30},
        "date_range_month": {"date_from": (utcnow() - timedelta(days=30)).date().isoformat(), "limit": 30},
        "merchant_exact": {"merchant": "Swiggy", "limit": 30},
        "category": {"category_id": "sys-exp-groceries", "limit": 30},
        "combined": {"category_id": "sys-exp-food-dining", "min_amount": "100", "max_amount": "2000",
                     "date_from": (utcnow() - timedelta(days=180)).date().isoformat(), "limit": 30},
        "text_search": {"q": "chai", "limit": 30},
        "amount_sort": {"sort": "amount_desc", "limit": 30},
    }
    results = {}
    for name, params in cases.items():
        ms, body = _timed(u, params)
        results[name] = round(ms, 1)
        assert len(body["items"]) <= 30
    # deep pagination stays cheap (keyset, no skip)
    cursor, pages, t0 = None, 0, time.perf_counter()
    while pages < 20:
        body = u.get(f"{API}/transactions", params={"limit": 100, **({"cursor": cursor} if cursor else {})}).json()
        cursor, pages = body["next_cursor"], pages + 1
        if not cursor:
            break
    results["paginate_2000_rows_ms_per_page"] = round((time.perf_counter() - t0) * 1000 / pages, 1)
    t0 = time.perf_counter()
    s = u.get(f"{API}/transactions/summary").json()
    results["summary_all_time"] = round((time.perf_counter() - t0) * 1000, 1)
    assert s["transaction_count"] == N
    print(f"\nPERF seeded {N} txns in {seed_s:.1f}s; best-of-3 latency (ms): {results}")
    budget = float(os.environ.get("PERF_BUDGET_MS", "2500"))
    for name, ms in results.items():
        assert ms < budget, f"{name} took {ms}ms"

    # index usage: none of the main query shapes may be a collection scan
    db = get_db()
    for f in ({}, {"merchant_key": "swiggy"}, {"category_ids": ["sys-exp-groceries"]}):
        plan = db.command("explain", {"find": "transactions", "filter": build_filter(uid, f),
                                      "sort": {"occurred_at": -1, "_id": -1}, "limit": 31}, verbosity="queryPlanner")
        assert "COLLSCAN" not in str(plan["queryPlanner"]["winningPlan"]), f


def test_concurrent_creates_and_retries(client, mailbox):
    from concurrent.futures import ThreadPoolExecutor

    u = make_user(client, mailbox)
    keys = [new_id() for _ in range(40)]

    def create(k):
        with TestClient(app) as c:
            r = c.post(f"{API}/transactions", json={"type": "expense", "amount": "12.34", "title": "load"},
                       headers={**u.h, "Idempotency-Key": k})
            return r.status_code

    t0 = time.perf_counter()
    with ThreadPoolExecutor(8) as ex:
        first = list(ex.map(create, keys))
        retries = list(ex.map(create, keys))  # every request retried, as after a network timeout
    elapsed = time.perf_counter() - t0
    print(f"\nPERF 80 concurrent create requests (40 unique + 40 retries) in {elapsed:.1f}s")
    assert first.count(201) == 40 and retries.count(200) == 40
    uid = u.get(f"{API}/users/me").json()["id"]
    assert get_db().transactions.count_documents({"user_id": uid}) == 40
