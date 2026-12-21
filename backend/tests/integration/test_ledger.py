from app.db import get_db
from tests.conftest import expense, key

API = "/api/v1"


def test_create_expense_with_defaults_and_exact_amount(user, accounts):
    r = user.post(f"{API}/transactions", {"type": "expense", "amount": "250.50", "merchant": "Swiggy",
                                          "category_id": "sys-exp-food-dining", "account_id": accounts["Savings"]["id"],
                                          "tags": ["lunch"], "occurred_at": "2026-12-01T13:05:00+05:30"}, key=key())
    assert r.status_code == 201, r.text
    t = r.json()["transaction"]
    assert t["amount_minor"] == 25050 and t["amount"] == "250.50" and t["currency"] == "INR"
    assert t["category"]["name"] == "Food & Dining" and t["account"]["name"] == "Savings"
    assert t["display_title"] == "Swiggy" and t["occurred_on_local"] == "2026-12-01"
    assert t["occurred_at"].startswith("2026-12-01T07:35:00")  # stored in UTC
    assert t["version"] == 1 and t["source"] == "manual" and t["status"] == "completed"
    doc = get_db().transactions.find_one({"_id": t["id"]})
    assert isinstance(doc["amount_minor"], int)


def test_income_and_category_kind_rules(user):
    r = user.post(f"{API}/transactions", {"type": "income", "amount": "50000", "category_id": "sys-inc-salary"}, key=key())
    assert r.status_code == 201
    r = user.post(f"{API}/transactions", {"type": "income", "amount": "1", "category_id": "sys-exp-food-dining"}, key=key())
    assert r.status_code == 409 and r.json()["error"]["code"] == "category_kind_mismatch"
    r = user.post(f"{API}/transactions", {"type": "expense", "amount": "1", "category_id": "sys-inc-salary"}, key=key())
    assert r.status_code == 409


def test_idempotent_create_replays_and_rejects_mismatch(user):
    k = key()
    body = {"type": "expense", "amount": "10.00", "title": "Tea"}
    r1 = user.post(f"{API}/transactions", body, key=k)
    r2 = user.post(f"{API}/transactions", body, key=k)
    assert r1.status_code == 201 and r2.status_code == 200
    assert r2.headers["Idempotent-Replayed"] == "true" and r2.json()["idempotent_replay"] is True
    assert r1.json()["transaction"]["id"] == r2.json()["transaction"]["id"]
    assert get_db().transactions.count_documents({"idempotency_key": k}) == 1
    r3 = user.post(f"{API}/transactions", {**body, "amount": "11.00"}, key=k)
    assert r3.status_code == 409 and r3.json()["error"]["code"] == "idempotency_key_reused"
    assert user.post(f"{API}/transactions", body).status_code == 422  # key is mandatory


def test_edit_with_version_and_audit_history(user, accounts):
    t = expense(user, "100.00", account_id=accounts["Savings"]["id"])
    r = user.patch(f"{API}/transactions/{t['id']}", {"version": 1, "amount": "120.00", "category_id": "sys-exp-groceries",
                                                     "notes": "Weekly veg"})
    assert r.status_code == 200
    t2 = r.json()
    assert t2["amount_minor"] == 12000 and t2["version"] == 2
    # stale version -> 409, nothing overwritten
    r = user.patch(f"{API}/transactions/{t['id']}", {"version": 1, "amount": "1.00"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "version_conflict"
    assert user.get(f"{API}/transactions/{t['id']}").json()["transaction"]["amount_minor"] == 12000
    # clearing a nullable field
    r = user.patch(f"{API}/transactions/{t['id']}", {"version": 2, "notes": None})
    assert r.json()["notes"] is None
    audit = user.get(f"{API}/transactions/{t['id']}/audit").json()
    assert [a["seq"] for a in audit] == [1, 2, 3]
    assert audit[0]["event_type"] == "expense_created"
    assert set(audit[1]["changed_fields"]) == {"amount_minor", "category_id", "notes"}
    assert audit[1]["changes"]["amount_minor"] == {"old": 10000, "new": 12000}
    assert audit[1]["actor_type"] == "user"


def test_no_op_patch_does_not_bump_version(user):
    t = expense(user, "5.00")
    r = user.patch(f"{API}/transactions/{t['id']}", {"version": 1, "amount": "5.00"})
    assert r.status_code == 200 and r.json()["version"] == 1


def test_switch_expense_to_income_requires_matching_category(user):
    t = expense(user, "5.00", category_id="sys-exp-shopping")
    r = user.patch(f"{API}/transactions/{t['id']}", {"version": 1, "type": "income"})
    assert r.status_code == 422
    r = user.patch(f"{API}/transactions/{t['id']}", {"version": 1, "type": "income", "category_id": "sys-inc-gifts"})
    assert r.status_code == 200 and r.json()["type"] == "income"


def test_delete_requires_confirmation_and_hides_from_lists(user):
    t = expense(user, "42.00", merchant="DeleteMe")
    assert user.delete(f"{API}/transactions/{t['id']}", params={"version": 1}).status_code == 422
    r = user.delete(f"{API}/transactions/{t['id']}", params={"version": 1, "confirm": "true"})
    assert r.status_code == 200 and r.json()["is_deleted"] is True
    assert user.get(f"{API}/transactions/{t['id']}").status_code == 404
    items = user.get(f"{API}/transactions", params={"merchant": "DeleteMe"}).json()["items"]
    assert items == []
    audit = user.get(f"{API}/transactions/{t['id']}/audit").json()
    assert audit[-1]["event_type"] == "expense_deleted"


def test_transfer_is_one_record_between_own_accounts(user, accounts):
    s, w = accounts["Savings"]["id"], accounts["Wallet"]["id"]
    r = user.post(f"{API}/transfers", {"amount": "5000", "from_account_id": s, "to_account_id": w}, key=key())
    assert r.status_code == 201, r.text
    t = r.json()["transaction"]
    assert t["type"] == "transfer" and t["account"]["id"] == s and t["counter_account"]["id"] == w
    assert t["display_title"] == "Savings → Wallet" and t["category"] is None
    assert get_db().transactions.count_documents({"_id": t["id"]}) == 1
    assert user.post(f"{API}/transfers", {"amount": "1", "from_account_id": s, "to_account_id": s}, key=key()).status_code == 422
    r = user.patch(f"{API}/transfers/{t['id']}", {"version": 1, "amount": "4500", "to_account_id": accounts["Cash"]["id"]})
    assert r.status_code == 200 and r.json()["counter_account"]["name"] == "Cash"
    # transfers can't become expenses
    assert user.patch(f"{API}/transactions/{t['id']}", {"version": 2, "type": "expense"}).status_code == 409
    # a transfer can be found by either account
    ids = [i["id"] for i in user.get(f"{API}/transactions", params={"account_id": accounts["Cash"]["id"]}).json()["items"]]
    assert t["id"] in ids
    assert user.delete(f"{API}/transfers/{t['id']}", params={"version": 2, "confirm": "true"}).status_code == 200


def test_transfer_currency_and_inactive_account_rules(user, accounts):
    usd = user.post(f"{API}/accounts", {"name": "USD card", "type": "debit_card", "currency": "USD"}).json()
    r = user.post(f"{API}/transfers", {"amount": "10", "from_account_id": accounts["Savings"]["id"],
                                       "to_account_id": usd["id"]}, key=key())
    assert r.status_code == 409 and r.json()["error"]["code"] == "currency_mismatch"
    user.post(f"{API}/accounts/{accounts['Cash']['id']}/deactivate")
    r = user.post(f"{API}/transfers", {"amount": "10", "from_account_id": accounts["Savings"]["id"],
                                       "to_account_id": accounts["Cash"]["id"]}, key=key())
    assert r.status_code == 409 and r.json()["error"]["code"] == "account_inactive"


def test_refunds_partial_full_and_limits(user):
    e = expense(user, "1000.00", category_id="sys-exp-shopping", merchant="Myntra")
    r1 = user.post(f"{API}/refunds", {"amount": "300.00", "refund_of_id": e["id"]}, key=key())
    assert r1.status_code == 201, r1.text
    ref1 = r1.json()["transaction"]
    assert ref1["type"] == "refund" and ref1["category"]["id"] == "sys-exp-shopping"  # derived from original
    detail = user.get(f"{API}/transactions/{e['id']}").json()
    assert detail["transaction"]["refunded_minor"] == 30000 and detail["transaction"]["refundable_minor"] == 70000
    assert [x["id"] for x in detail["linked_refunds"]] == [ref1["id"]]
    assert user.get(f"{API}/refunds/{ref1['id']}").json()["original_expense"]["id"] == e["id"]
    # exceeding the remaining amount is rejected
    r = user.post(f"{API}/refunds", {"amount": "700.01", "refund_of_id": e["id"]}, key=key())
    assert r.status_code == 409 and r.json()["error"]["code"] == "refund_exceeds_original"
    assert r.json()["error"]["details"]["refundable_minor"] == 70000
    assert user.post(f"{API}/refunds", {"amount": "700.00", "refund_of_id": e["id"]}, key=key()).status_code == 201
    # expense amount can't drop below refunded total
    v = user.get(f"{API}/transactions/{e['id']}").json()["transaction"]["version"]
    r = user.patch(f"{API}/transactions/{e['id']}", {"version": v, "amount": "999.99"})
    assert r.status_code == 409 and r.json()["error"]["code"] == "amount_below_refunded"
    # editing a refund amount re-checks the limit
    r = user.patch(f"{API}/refunds/{ref1['id']}", {"version": ref1["version"], "amount": "300.01"})
    assert r.status_code == 409
    r = user.patch(f"{API}/refunds/{ref1['id']}", {"version": ref1["version"], "amount": "200.00"})
    assert r.status_code == 200
    assert user.get(f"{API}/transactions/{e['id']}").json()["transaction"]["refunded_minor"] == 90000
    # deleting a refund frees the amount
    v = user.get(f"{API}/refunds/{ref1['id']}").json()["transaction"]["version"]
    assert user.delete(f"{API}/refunds/{ref1['id']}", params={"version": v, "confirm": "true"}).status_code == 200
    assert user.get(f"{API}/transactions/{e['id']}").json()["transaction"]["refunded_minor"] == 70000
    audit_types = [a["event_type"] for a in user.get(f"{API}/transactions/{e['id']}/audit").json()]
    assert audit_types.count("refund_linked") == 2 and "refund_changed" in audit_types and "refund_unlinked" in audit_types


def test_refund_unlink_relink_and_unlinked_refund(user):
    e1, e2 = expense(user, "100.00"), expense(user, "100.00", title="Other")
    ref = user.post(f"{API}/refunds", {"amount": "40.00", "refund_of_id": e1["id"]}, key=key()).json()["transaction"]
    r = user.patch(f"{API}/refunds/{ref['id']}", {"version": 1, "refund_of_id": e2["id"]})
    assert r.status_code == 200
    get = lambda i: user.get(f"{API}/transactions/{i}").json()["transaction"]  # noqa: E731
    assert get(e1["id"])["refunded_minor"] == 0 and get(e2["id"])["refunded_minor"] == 4000
    r = user.patch(f"{API}/refunds/{ref['id']}", {"version": 2, "refund_of_id": None})
    assert r.status_code == 200 and r.json()["refund_of_id"] is None
    assert get(e2["id"])["refunded_minor"] == 0
    # refund without a known original
    r = user.post(f"{API}/refunds", {"amount": "15.00", "merchant": "Amazon"}, key=key())
    assert r.status_code == 201 and r.json()["transaction"]["refund_of_id"] is None


def test_refund_link_validation(user):
    inc = user.post(f"{API}/transactions", {"type": "income", "amount": "10"}, key=key()).json()["transaction"]
    r = user.post(f"{API}/refunds", {"amount": "1", "refund_of_id": inc["id"]}, key=key())
    assert r.status_code == 409 and r.json()["error"]["code"] == "invalid_refund_link"
    e = expense(user, "10.00")
    r = user.post(f"{API}/refunds", {"amount": "1", "currency": "USD", "refund_of_id": e["id"]}, key=key())
    assert r.status_code == 409 and r.json()["error"]["code"] == "currency_mismatch"
    r = user.post(f"{API}/transactions", {"type": "expense", "amount": "1", "refund_of_id": e["id"]}, key=key())
    assert r.status_code == 422


def test_delete_expense_with_refunds(user):
    e = expense(user, "100.00")
    ref = user.post(f"{API}/refunds", {"amount": "10.00", "refund_of_id": e["id"]}, key=key()).json()["transaction"]
    v = user.get(f"{API}/transactions/{e['id']}").json()["transaction"]["version"]
    r = user.delete(f"{API}/transactions/{e['id']}", params={"version": v, "confirm": "true"})
    assert r.status_code == 409 and r.json()["error"]["details"]["refund_ids"] == [ref["id"]]
    r = user.delete(f"{API}/transactions/{e['id']}", params={"version": v, "confirm": "true", "with_refunds": "true"})
    assert r.status_code == 200
    assert user.get(f"{API}/transactions/{ref['id']}").status_code == 404


def test_categories_custom_archive_and_protection(user):
    cats = user.get(f"{API}/categories").json()
    assert len([c for c in cats if c["is_system"] and c["kind"] == "expense"]) == 12
    assert len([c for c in cats if c["is_system"] and c["kind"] == "income"]) == 6
    r = user.post(f"{API}/categories", {"kind": "expense", "name": "Pets", "color": "#aa00ff", "icon": "paw"})
    assert r.status_code == 201
    pets = r.json()
    assert user.post(f"{API}/categories", {"kind": "expense", "name": "pets"}).status_code == 409
    assert user.post(f"{API}/categories", {"kind": "expense", "name": "groceries"}).status_code == 409
    assert user.post(f"{API}/categories", {"kind": "income", "name": "Pets"}).status_code == 201  # different kind
    assert user.patch(f"{API}/categories/sys-exp-groceries", {"name": "Mine"}).status_code == 403
    assert user.post(f"{API}/categories/sys-exp-groceries/archive").status_code == 403
    t = expense(user, "10.00", category_id=pets["id"])
    assert user.post(f"{API}/categories/{pets['id']}/archive").json()["is_archived"] is True
    # existing transaction keeps (and shows) its archived category; new ones can't use it
    detail = user.get(f"{API}/transactions/{t['id']}").json()["transaction"]
    assert detail["category"]["is_archived"] is True
    r = user.post(f"{API}/transactions", {"type": "expense", "amount": "1", "category_id": pets["id"]}, key=key())
    assert r.status_code == 409 and r.json()["error"]["code"] == "category_archived"
    # editing other fields of that transaction still works
    assert user.patch(f"{API}/transactions/{t['id']}", {"version": 1, "notes": "ok"}).status_code == 200
    assert pets["id"] not in [c["id"] for c in user.get(f"{API}/categories").json()]
    assert user.post(f"{API}/categories/{pets['id']}/restore").json()["is_archived"] is False
    r = user.patch(f"{API}/categories/{pets['id']}", {"name": "Pet care", "color": "#00AA00"})
    assert r.status_code == 200 and r.json()["name"] == "Pet care"


def test_payment_methods(user, accounts):
    r = user.post(f"{API}/payment-methods", {"name": "GPay", "kind": "upi", "account_id": accounts["Savings"]["id"]})
    assert r.status_code == 201
    pm = r.json()
    assert user.post(f"{API}/payment-methods", {"name": "gpay", "kind": "upi"}).status_code == 409
    t = expense(user, "20.00", payment_method_id=pm["id"], account_id=accounts["Savings"]["id"])
    assert t["payment_method"]["name"] == "GPay" and t["account"]["name"] == "Savings"
    assert user.post(f"{API}/payment-methods/{pm['id']}/deactivate").json()["is_active"] is False
    r = user.post(f"{API}/transactions", {"type": "expense", "amount": "1", "payment_method_id": pm["id"]}, key=key())
    assert r.status_code == 409
    assert user.patch(f"{API}/payment-methods/{pm['id']}", {"name": "Google Pay"}).json()["name"] == "Google Pay"


def test_pending_status_and_validation_errors(user):
    r = user.post(f"{API}/transactions", {"type": "expense", "amount": "500", "status": "pending"}, key=key())
    assert r.status_code == 201 and r.json()["transaction"]["status"] == "pending"
    for bad in ({"type": "expense", "amount": 10}, {"type": "expense", "amount": "-1"}, {"type": "expense", "amount": "1.001"},
                {"type": "expense", "amount": "1", "currency": "ABC"}, {"type": "loan", "amount": "1"},
                {"type": "expense", "amount": "1", "occurred_at": "yesterday"},
                {"type": "expense", "amount": "1", "tags": ["x"] * 21}, {"type": "expense", "amount": "1", "title": "x" * 121}):
        r = user.post(f"{API}/transactions", bad, key=key())
        assert r.status_code == 422, bad


def test_retry_without_occurred_at_replays(user):
    k = key()
    body = {"type": "expense", "amount": "7.00", "title": "No date sent"}
    r1 = user.post(f"{API}/transactions", body, key=k)
    r2 = user.post(f"{API}/transactions", body, key=k)
    assert r1.status_code == 201 and r2.status_code == 200
    assert r1.json()["transaction"]["id"] == r2.json()["transaction"]["id"]
