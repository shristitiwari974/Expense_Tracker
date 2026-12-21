"""The ten mandatory accounting rules, each verified against the real ledger + database."""

import pytest
from pymongo.errors import DuplicateKeyError, WriteError

from app.core.util import utcnow
from app.db import get_db
from app.ledger import transactions as ledger
from tests.conftest import expense, key

API = "/api/v1"
PERIOD = {"date_from": "2026-06-01", "date_to": "2026-06-30"}
AT = "2026-06-15T12:00:00+05:30"


def totals(u):
    return u.get(f"{API}/transactions/summary", params=PERIOD).json()


def test_rule1_net_cash_flow_is_income_minus_expenses_not_balance(user):
    user.post(f"{API}/transactions", {"type": "income", "amount": "1000.00", "occurred_at": AT}, key=key())
    expense(user, "400.00", occurred_at=AT)
    t = totals(user)
    assert t["net_cash_flow_minor"] == 100000 - 40000
    assert "balance" not in "".join(k for k in t)  # no balance field is ever reported


def test_rule2_transfers_are_neither_income_nor_expense(user, accounts):
    before = totals(user)
    r = user.post(f"{API}/transfers", {"amount": "5000", "from_account_id": accounts["Savings"]["id"],
                                       "to_account_id": accounts["Wallet"]["id"], "occurred_at": AT}, key=key())
    assert r.status_code == 201
    after = totals(user)
    for f in ("expense_total_minor", "income_total_minor", "net_cash_flow_minor", "net_spending_minor"):
        assert after[f] == before[f]
    assert after["transfer_count"] == before["transfer_count"] + 1
    # transfer stays one record, so it can't be double counted under either account
    ids = [t["id"] for t in user.get(f"{API}/transactions", params={"type": "transfer"}).json()["items"]]
    assert len(ids) == 1


def test_rule3_and_4_refunds_link_and_are_not_income(user):
    e = expense(user, "1000.00", occurred_at=AT)
    user.post(f"{API}/refunds", {"amount": "250.00", "refund_of_id": e["id"], "occurred_at": AT}, key=key())
    user.post(f"{API}/refunds", {"amount": "50.00", "occurred_at": AT}, key=key())  # unlinked refund
    t = totals(user)
    assert t["income_total_minor"] == 0
    assert t["refund_total_minor"] == 30000
    assert t["net_spending_minor"] == 100000 - 30000
    assert t["net_cash_flow_minor"] == -(100000 - 30000)
    assert user.get(f"{API}/transactions", params={"type": "income"}).json()["items"] == []


def test_partial_refunds_never_exceed_the_original_even_bypassing_the_service(user):
    e = expense(user, "100.00", occurred_at=AT)
    user.post(f"{API}/refunds", {"amount": "60.00", "refund_of_id": e["id"]}, key=key())
    assert user.post(f"{API}/refunds", {"amount": "40.01", "refund_of_id": e["id"]}, key=key()).status_code == 409
    # Database validator is the last line of defence
    with pytest.raises(WriteError):
        get_db().transactions.update_one({"_id": e["id"]}, {"$set": {"refunded_minor": 10001}})


def test_rule5_pending_unpaid_invoice_is_not_a_paid_expense(user):
    user.post(f"{API}/transactions", {"type": "expense", "amount": "5000", "status": "pending", "occurred_at": AT}, key=key())
    assert totals(user)["expense_total_minor"] == 0


def test_rule6_invoice_and_its_payment_are_not_counted_twice(user):
    """Invoice processing is a later module; the ledger already guarantees at most ONE live completed
    entry per invoice reference (unique index), so an invoice can never be paid twice in totals."""
    uid = user.get(f"{API}/users/me").json()["id"]
    from datetime import datetime

    occurred = datetime.fromisoformat(AT)
    base = {"type": "expense", "amount_minor": 99900, "currency": "INR", "occurred_at": occurred}
    actor = {"type": "system", "id": "test"}
    ledger.create(uid, {**base, "status": "pending"}, idempotency_key=key(), actor=actor, fp="a",
                  server_fields={"invoice_ref": "INV-42", "source": "invoice"})
    ledger.create(uid, {**base, "status": "completed"}, idempotency_key=key(), actor=actor, fp="b",
                  server_fields={"invoice_ref": "INV-42", "source": "invoice"})
    with pytest.raises(DuplicateKeyError):
        ledger.create(uid, {**base, "status": "completed"}, idempotency_key=key(), actor=actor, fp="c",
                      server_fields={"invoice_ref": "INV-42", "source": "invoice"})
    assert totals(user)["expense_total_minor"] == 99900


def test_rule7_amounts_are_exact_integers(user):
    for amt in ("0.10", "0.20", "0.30", "1234567.89"):
        expense(user, amt, occurred_at=AT)
    t = totals(user)
    assert t["expense_total_minor"] == 10 + 20 + 30 + 123456789
    for doc in get_db().transactions.find({"user_id": user.get(f"{API}/users/me").json()["id"]}):
        assert isinstance(doc["amount_minor"], int)
    with pytest.raises(WriteError):  # DB refuses floats / non-positive / oversize amounts
        get_db().transactions.insert_one({**doc, "_id": "float-test", "idempotency_key": None, "amount_minor": 10.5})
    with pytest.raises(WriteError):
        get_db().transactions.insert_one({**doc, "_id": "neg-test", "idempotency_key": None, "amount_minor": -1})


def test_rule8_deleted_entries_excluded_from_totals(user):
    e = expense(user, "300.00", occurred_at=AT)
    assert totals(user)["expense_total_minor"] == 30000
    user.delete(f"{API}/transactions/{e['id']}", params={"version": 1, "confirm": "true"})
    assert totals(user)["expense_total_minor"] == 0


def test_rule9_failed_writes_do_not_partially_modify_or_report_success(user):
    e = expense(user, "100.00", occurred_at=AT)
    before_audit = get_db().transaction_audit.count_documents({"transaction_id": e["id"]})
    # A refund that fails validation after the original was looked up must leave nothing behind.
    r = user.post(f"{API}/refunds", {"amount": "500.00", "refund_of_id": e["id"]}, key=key())
    assert r.status_code == 409 and "transaction" not in r.json()
    doc = get_db().transactions.find_one({"_id": e["id"]})
    assert doc["refunded_minor"] == 0 and doc["version"] == 1
    assert get_db().transaction_audit.count_documents({"transaction_id": e["id"]}) == before_audit
    assert get_db().transactions.count_documents({"refund_of_id": e["id"]}) == 0


def test_rule9_rollback_inside_transaction(user, accounts):
    """Force a failure after the refund's first write; the whole multi-document change rolls back."""
    from app.ledger import audit as audit_mod

    e = expense(user, "100.00", occurred_at=AT)
    original_write = audit_mod.write
    calls = {"n": 0}

    def failing_write(**kw):
        calls["n"] += 1
        if calls["n"] == 2:  # after refund_linked audit on the original, before the refund's own audit
            raise RuntimeError("simulated crash")
        return original_write(**kw)

    audit_mod.write = failing_write
    try:
        r = user.post(f"{API}/refunds", {"amount": "10.00", "refund_of_id": e["id"]}, key=key())
    finally:
        audit_mod.write = original_write
    assert r.status_code == 500
    doc = get_db().transactions.find_one({"_id": e["id"]})
    assert doc["refunded_minor"] == 0 and doc["version"] == 1
    assert get_db().transactions.count_documents({"refund_of_id": e["id"]}) == 0


def test_rule10_every_entry_has_exactly_one_owner_and_totals_are_scoped(user, other_user):
    expense(user, "10.00", occurred_at=AT)
    expense(other_user, "99.00", occurred_at=AT)
    assert totals(user)["expense_total_minor"] == 1000
    assert totals(other_user)["expense_total_minor"] == 9900
    assert get_db().transactions.count_documents({"user_id": {"$exists": False}}) == 0


def test_totals_never_mix_currencies(user):
    expense(user, "10.00", occurred_at=AT)
    user.post(f"{API}/transactions", {"type": "expense", "amount": "5.00", "currency": "USD", "occurred_at": AT}, key=key())
    assert totals(user)["expense_total_minor"] == 1000
    usd = user.get(f"{API}/transactions/summary", params={**PERIOD, "currency": "USD"}).json()
    assert usd["expense_total_minor"] == 500


def test_ledger_db_invariants_reject_malformed_transfers(user, accounts):
    uid = user.get(f"{API}/users/me").json()["id"]
    now = utcnow()
    base = {"user_id": uid, "amount_minor": 1, "currency": "INR", "occurred_at": now, "status": "completed",
            "source": "manual", "is_deleted": False, "refunded_minor": 0, "tags": [], "created_at": now,
            "updated_at": now, "version": 1}
    a = accounts["Savings"]["id"]
    for bad in ({"type": "transfer", "account_id": a, "counter_account_id": a},
                {"type": "transfer", "account_id": a, "counter_account_id": None},
                {"type": "expense", "counter_account_id": a},
                {"type": "income", "refund_of_id": "x"},
                {"type": "income", "refunded_minor": 1}):
        with pytest.raises(WriteError):
            get_db().transactions.insert_one({**base, "_id": key(), **bad})
