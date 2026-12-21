"""Budgets and receipt reading: authentication and cross-user isolation."""

from __future__ import annotations

from typing import Any

from tests.conftest import User

API = "/api/v1"


def test_endpoints_require_authentication(client: Any) -> None:
    assert client.get(f"{API}/budgets").status_code == 401
    assert client.post(f"{API}/budgets", json={"amount": "1"}).status_code == 401
    assert client.patch(f"{API}/budgets/x", json={"amount": "1", "version": 1}).status_code == 401
    assert client.delete(f"{API}/budgets/x", params={"version": 1}).status_code == 401
    assert client.post(f"{API}/ai/extract", json={"kind": "image", "mime_type": "image/png",
                                                   "data_base64": "AAAA"}).status_code == 401


def test_budgets_are_isolated_between_users(user: User, other_user: User) -> None:
    b = user.post(f"{API}/budgets", {"amount": "100"}).json()
    # another user can't see, change or delete it, and gets 404 (no existence oracle)
    assert other_user.get(f"{API}/budgets").json()["overall"] is None
    assert other_user.patch(f"{API}/budgets/{b['id']}", {"amount": "1", "version": 1}).status_code == 404
    assert other_user.patch(f"{API}/budgets/{b['id']}", {"amount": "1", "version": 99}).status_code == 404
    assert other_user.delete(f"{API}/budgets/{b['id']}", params={"version": 1}).status_code == 404
    assert user.get(f"{API}/budgets").json()["overall"]["amount_minor"] == 10000
    # the other user can create their own overall budget (uniqueness is per user)
    assert other_user.post(f"{API}/budgets", {"amount": "100"}).status_code == 201
    # nobody can budget on someone else's custom category
    cat = user.post(f"{API}/categories", {"name": "Private stuff", "kind": "expense"}).json()
    assert other_user.post(f"{API}/budgets", {"amount": "1", "category_id": cat["id"]}).status_code == 404
    # spending of one user never leaks into another's budget
    assert user.post(f"{API}/transactions", {"type": "expense", "amount": "50", "title": "x"},
                     headers={"Idempotency-Key": "k-" + b["id"]}).status_code == 201
    assert other_user.get(f"{API}/budgets").json()["total_spent_minor"] == 0
