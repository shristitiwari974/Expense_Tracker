"""AI assistant end-to-end through the HTTP API with a real (isolated) database and a scripted model.

Only the language model is faked. Every tool runs for real through the ledger services, so these
tests check what was actually stored - not what the model said.
"""

from __future__ import annotations

import json
import uuid
from collections.abc import Callable, Iterator
from types import SimpleNamespace as NS
from typing import Any

import pytest
from pymongo.errors import AutoReconnect

from app.ai.llm import LLMUnavailable
from app.ai.router import get_llm
from tests.conftest import User, expense, key

pytestmark = pytest.mark.integration

Step = NS | Callable[[list[dict[str, Any]]], NS] | Exception


def tool(name: str, inp: dict[str, Any], id_: str | None = None) -> NS:
    return NS(type="tool_use", id=id_ or f"tu_{uuid.uuid4().hex[:8]}", name=name, input=inp)


def say(t: str) -> NS:
    return NS(content=[NS(type="text", text=t)], stop_reason="end_turn")


def call(*blocks: NS) -> NS:
    return NS(content=list(blocks), stop_reason="tool_use")


class ScriptedLLM:
    def __init__(self) -> None:
        self.script: list[Step] = []
        self.calls: list[list[dict[str, Any]]] = []

    def respond(self, *, system: Any, messages: list[dict[str, Any]], tools: Any) -> Any:
        self.calls.append(list(messages))
        step = self.script.pop(0)
        if isinstance(step, Exception):
            raise step
        return step(messages) if callable(step) else step

    def tool_results(self, call_index: int) -> list[dict[str, Any]]:
        """Parsed tool results the model received at the start of call `call_index`."""
        last = self.calls[call_index][-1]
        return [{**b, "body": json.loads(b["content"])} for b in last["content"]]


@pytest.fixture
def llm(client: Any) -> Iterator[ScriptedLLM]:
    from app.main import app

    fake = ScriptedLLM()
    app.dependency_overrides[get_llm] = lambda: fake
    yield fake
    app.dependency_overrides.pop(get_llm, None)


def chat(u: User, message: str, conversation_id: str | None = None, k: str | None = None) -> Any:
    body: dict[str, Any] = {"message": message}
    if conversation_id:
        body["conversation_id"] = conversation_id
    return u.post("/api/v1/ai/chat", body, key=k or key())


def txns(u: User, **params: Any) -> list[dict[str, Any]]:
    r = u.get("/api/v1/transactions", params={"limit": 100, **params})
    assert r.status_code == 200, r.text
    return r.json()["items"]


def cat_id(u: User, name: str) -> str:
    cats = u.get("/api/v1/categories").json()
    return next(c["id"] for c in cats if c["name"] == name)


# ---------------------------------------------------------------- 1. create

def test_clear_expense_is_saved_through_the_ledger(user: User, llm: ScriptedLLM) -> None:
    llm.script = [call(tool("create_expense", {"amount": "500", "category": "Groceries", "title": "Groceries"})),
                  say("Added ₹500 for groceries today.")]
    r = chat(user, "I spent 500 on groceries today.")
    assert r.status_code == 200, r.text
    out = r.json()
    card = out["actions"][0]
    assert card["type"] == "transaction_created"
    saved = txns(user)
    assert len(saved) == 1 and saved[0]["id"] == card["transaction"]["id"]
    assert saved[0]["amount_minor"] == 50000 and saved[0]["category"]["name"] == "Groceries"
    assert saved[0]["source"] == "ai_agent" and saved[0]["type"] == "expense"
    audit = user.get(f"/api/v1/transactions/{saved[0]['id']}/audit").json()
    assert audit[0]["actor_type"] == "ai_agent"
    assert llm.tool_results(1)[0]["body"]["status"] == "saved"


def test_missing_amount_saves_nothing(user: User, llm: ScriptedLLM) -> None:
    llm.script = [say("How much did you spend on groceries?")]
    out = chat(user, "I bought groceries").json()
    assert out["actions"] == [] and txns(user) == []


def test_two_expenses_in_one_message(user: User, llm: ScriptedLLM) -> None:
    llm.script = [call(tool("create_expense", {"amount": "500", "category": "Groceries"}),
                       tool("create_expense", {"amount": "200", "category": "Food & Dining", "title": "Snacks"})),
                  say("Added both.")]
    out = chat(user, "500 on groceries and 200 on snacks").json()
    assert [a["type"] for a in out["actions"]] == ["transaction_created"] * 2
    assert sorted(t["amount_minor"] for t in txns(user)) == [20000, 50000]


def test_retried_chat_request_does_not_save_twice(user: User, llm: ScriptedLLM) -> None:
    llm.script = [call(tool("create_expense", {"amount": "120", "title": "Coffee"})), say("Saved.")]
    k = key()
    first = chat(user, "120 for coffee", k=k).json()
    second = chat(user, "120 for coffee", k=k).json()
    assert len(llm.calls) == 2  # the retry was answered from the stored turn, not the model
    assert second["idempotent_replay"] is True and second["actions"] == first["actions"]
    assert len(txns(user)) == 1
    # Same key, different message: refused rather than silently mixed up.
    assert chat(user, "something else", k=k).status_code == 409


def test_follow_up_message_uses_conversation_context(user: User, llm: ScriptedLLM) -> None:
    llm.script = [call(tool("create_expense", {"amount": "500", "category": "Groceries"})), say("Added.")]
    conv = chat(user, "I spent 500 on groceries").json()["conversation_id"]
    llm.script = [call(tool("create_expense", {"amount": "200", "title": "Snacks"})), say("Added snacks too.")]
    out = chat(user, "Also add 200 for snacks", conversation_id=conv).json()
    assert out["conversation_id"] == conv
    history = llm.calls[2]
    assert history[0]["content"] == "I spent 500 on groceries"
    assert "transaction_id=" in history[1]["content"]  # earlier result is visible for follow-ups
    assert len(txns(user)) == 2


# ---------------------------------------------------------------- 2. search

def test_search_returns_only_own_matching_transactions(user: User, other_user: User, llm: ScriptedLLM) -> None:
    expense(user, "1500", title="Hotel", category_id=cat_id(user, "Travel & Transport"))
    expense(user, "300", title="Dinner", category_id=cat_id(user, "Food & Dining"))
    expense(other_user, "999", title="Dinner")
    llm.script = [call(tool("search_transactions", {"min_amount": "1000"})),
                  call(tool("search_transactions", {"query": "dinner"})), say("Found them.")]
    out = chat(user, "Show expenses above 1000, and my dinner").json()
    found = [a for a in out["actions"] if a["type"] == "transactions_found"]
    assert [t["display_title"] for t in found[0]["items"]] == ["Hotel"]
    assert [t["amount_minor"] for t in found[1]["items"]] == [30000]  # not the other user's 999


# ---------------------------------------------------------------- 5. summaries (deterministic)

def test_monthly_and_category_summary_match_the_ledger(user: User, accounts: dict[str, Any],
                                                       llm: ScriptedLLM) -> None:
    food = cat_id(user, "Food & Dining")
    meal = expense(user, "1000.50", category_id=food)
    expense(user, "250", category_id=cat_id(user, "Groceries"))
    user.post("/api/v1/refunds", {"amount": "200", "refund_of_id": meal["id"]}, key=key())
    user.post("/api/v1/transfers", {"amount": "5000", "from_account_id": accounts["Savings"]["id"],
                                    "to_account_id": accounts["Wallet"]["id"]}, key=key())
    user.post("/api/v1/transactions", {"type": "income", "amount": "40000", "title": "Salary"}, key=key())
    llm.script = [call(tool("get_spending_summary", {"period": "this_month", "top_expenses": 2}),
                       tool("get_spending_summary", {"period": "this_month", "category": "Food & Dining",
                                                     "compare_with_previous": True})),
                  say("Done.")]
    out = chat(user, "How much did I spend this month, and on food?").json()
    month, food_s = [a for a in out["actions"] if a["type"] == "spending_summary"]
    ledger = user.get("/api/v1/transactions/summary",
                      params={"date_from": month["date_from"], "date_to": month["date_to"]}).json()
    assert month["net_spending_minor"] == ledger["net_spending_minor"] == 100050 + 25000 - 20000
    assert month["income_total_minor"] == 4000000  # transfer is not income or spending
    assert sum(c["net_spending_minor"] for c in month["by_category"]) == month["net_spending_minor"]
    assert [t["amount_minor"] for t in month["biggest_expenses"]] == [100050, 25000]
    assert food_s["category"] == {"name": "Food & Dining", "net_spending_minor": 80050}  # refund reduces food
    assert food_s["comparison"]["net_spending_minor"] == 0 and food_s["comparison"]["change_minor"] == 80050
    body = llm.tool_results(1)[0]["body"]
    assert body["spent"] == "1050.50"  # what the model is given to quote, as an exact string


# ---------------------------------------------------------------- 3. update

def test_update_changes_the_identified_transaction(user: User, llm: ScriptedLLM) -> None:
    lunch = expense(user, "400", title="Lunch")
    llm.script = [call(tool("update_transaction", {"transaction_id": lunch["id"], "expected_version": 1,
                                                   "new_amount": "350"})),
                  say("Changed to ₹350.")]
    out = chat(user, "Change my lunch expense to 350").json()
    assert out["actions"][0]["type"] == "transaction_updated"
    now = user.get(f"/api/v1/transactions/{lunch['id']}").json()["transaction"]
    assert now["amount_minor"] == 35000 and now["version"] == 2


def test_ambiguous_update_changes_nothing_and_offers_candidates(user: User, llm: ScriptedLLM) -> None:
    a = expense(user, "400", title="Lunch")
    b = expense(user, "450", title="Lunch with team")
    llm.script = [call(tool("update_transaction", {"match_text": "lunch", "new_amount": "350"})),
                  say("Which lunch did you mean?")]
    out = chat(user, "Change my lunch expense to 350").json()
    assert out["actions"][0]["type"] == "choose_transaction"
    assert {t["id"] for t in out["actions"][0]["items"]} == {a["id"], b["id"]}
    assert llm.tool_results(1)[0]["body"]["status"] == "ambiguous"
    assert sorted(t["amount_minor"] for t in txns(user)) == [40000, 45000]


def test_stale_version_is_reported_not_overwritten(user: User, llm: ScriptedLLM) -> None:
    t = expense(user, "400", title="Lunch")
    assert user.patch(f"/api/v1/transactions/{t['id']}", {"version": 1, "title": "Team lunch"}).status_code == 200
    llm.script = [call(tool("update_transaction", {"transaction_id": t["id"], "expected_version": 1,
                                                   "new_amount": "350"})), say("It changed meanwhile.")]
    chat(user, "change lunch to 350")
    res = llm.tool_results(1)[0]
    assert res["is_error"] and res["body"]["error"] == "version_conflict"
    assert txns(user)[0]["amount_minor"] == 40000


# ---------------------------------------------------------------- 4. delete needs an explicit tap

def test_delete_is_only_proposed_until_confirmed(user: User, llm: ScriptedLLM) -> None:
    t = expense(user, "90", title="Chips")
    llm.script = [call(tool("delete_transaction", {"latest": True})), say("Tap Delete to confirm.")]
    out = chat(user, "Delete my last expense").json()
    card = out["actions"][0]
    assert card["type"] == "confirm_delete" and card["transaction"]["id"] == t["id"]
    assert len(txns(user)) == 1  # still there: the model cannot delete
    r = user.post(f"/api/v1/ai/actions/{card['action_id']}/confirm")
    assert r.status_code == 200 and r.json()["status"] == "deleted"
    assert txns(user) == []
    again = user.post(f"/api/v1/ai/actions/{card['action_id']}/confirm").json()
    assert again["already_done"] is True  # double tap is harmless


def test_cancelled_deletion_cannot_be_confirmed(user: User, llm: ScriptedLLM) -> None:
    expense(user, "90", title="Chips")
    llm.script = [call(tool("delete_transaction", {"match_text": "chips"})), say("Confirm?")]
    action = chat(user, "remove chips").json()["actions"][0]["action_id"]
    assert user.post(f"/api/v1/ai/actions/{action}/cancel").json()["status"] == "cancelled"
    assert user.post(f"/api/v1/ai/actions/{action}/confirm").status_code == 409
    assert len(txns(user)) == 1


def test_delete_with_edit_in_between_is_refused(user: User, llm: ScriptedLLM) -> None:
    t = expense(user, "90", title="Chips")
    llm.script = [call(tool("delete_transaction", {"transaction_id": t["id"]})), say("Confirm?")]
    action = chat(user, "delete chips").json()["actions"][0]["action_id"]
    user.patch(f"/api/v1/transactions/{t['id']}", {"version": 1, "amount": "95"})
    assert user.post(f"/api/v1/ai/actions/{action}/confirm").status_code == 409
    assert len(txns(user)) == 1


# ---------------------------------------------------------------- isolation and failures

def test_tools_cannot_reach_another_users_data(user: User, other_user: User, llm: ScriptedLLM) -> None:
    theirs = expense(other_user, "700", title="Rent share")
    llm.script = [call(tool("update_transaction", {"transaction_id": theirs["id"], "new_amount": "1"}),
                       tool("delete_transaction", {"transaction_id": theirs["id"]})),
                  say("I couldn't find that.")]
    chat(user, "change their rent")
    results = llm.tool_results(1)
    assert all(r["is_error"] and r["body"]["error"] == "not_found" for r in results)
    assert txns(other_user)[0]["amount_minor"] == 70000

    # Another user's pending deletion can't be confirmed by this user.
    llm.script = [call(tool("delete_transaction", {"transaction_id": theirs["id"]})), say("Confirm?")]
    action = chat(other_user, "delete rent share").json()["actions"][0]["action_id"]
    assert user.post(f"/api/v1/ai/actions/{action}/confirm").status_code == 404
    assert len(txns(other_user)) == 1


def test_chat_requires_authentication(client: Any) -> None:
    r = client.post("/api/v1/ai/chat", json={"message": "hi"}, headers={"Idempotency-Key": key()})
    assert r.status_code == 401


def test_unknown_conversation_of_someone_else_is_not_found(user: User, other_user: User, llm: ScriptedLLM) -> None:
    llm.script = [say("hi")]
    conv = chat(other_user, "hello").json()["conversation_id"]
    assert chat(user, "hello", conversation_id=conv).status_code == 404


def test_database_failure_is_reported_as_failure(user: User, llm: ScriptedLLM,
                                                 monkeypatch: pytest.MonkeyPatch) -> None:
    from app.ledger import transactions as ledger

    def boom(*a: Any, **k: Any) -> Any:
        raise AutoReconnect("simulated outage")

    monkeypatch.setattr(ledger, "create", boom)
    llm.script = [call(tool("create_expense", {"amount": "500"})), say("Sorry, that failed and nothing was saved.")]
    out = chat(user, "500 on groceries").json()
    res = llm.tool_results(1)[0]
    assert res["is_error"] and res["body"]["error"] == "database_error"
    assert out["actions"] == []
    monkeypatch.undo()
    assert txns(user) == []


def test_model_unavailable_returns_503_and_saves_nothing(user: User, llm: ScriptedLLM) -> None:
    llm.script = [LLMUnavailable("not_configured", "The AI assistant isn't set up on the server yet.")]
    r = chat(user, "500 on groceries")
    assert r.status_code == 503 and r.json()["error"]["code"] == "ai_unavailable"
    assert txns(user) == []


def test_invalid_tool_arguments_write_nothing(user: User, llm: ScriptedLLM) -> None:
    llm.script = [call(tool("create_expense", {"amount": "12.345"}),
                       tool("create_expense", {"amount": "10", "category": "Not a category"})),
                  say("Those didn't work.")]
    chat(user, "add stuff")
    assert all(r["is_error"] for r in llm.tool_results(1))
    assert txns(user) == []
