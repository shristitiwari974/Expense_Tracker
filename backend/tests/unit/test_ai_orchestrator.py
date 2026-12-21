"""AI orchestrator and tool-argument tests that need no database and no network (scripted fake model)."""

from __future__ import annotations

import json
from datetime import date
from types import SimpleNamespace as NS
from typing import Any

import pytest

from app.ai import orchestrator, tools
from app.ai.llm import LLMUnavailable
from app.ai.tools import ToolContext, ToolOutput, execute, period_bounds
from app.auth.service import AuthContext

pytestmark = pytest.mark.unit


def ctx() -> ToolContext:
    auth = AuthContext(user={"_id": "u1", "preferences": {"timezone": "Asia/Kolkata", "currency": "INR"}},
                       session={"_id": "s1"})
    return ToolContext(auth=auth, conversation_id="c1", turn_key="k1", today=date(2026, 12, 20),
                       tz="Asia/Kolkata", currency="INR")


def tool_use(name: str, inp: dict[str, Any], id_: str = "tu1") -> NS:
    return NS(type="tool_use", id=id_, name=name, input=inp)


def text(t: str) -> NS:
    return NS(type="text", text=t)


class FakeLLM:
    def __init__(self, *responses: Any):
        self.responses = list(responses)
        self.calls: list[list[dict[str, Any]]] = []

    def respond(self, *, system: Any, messages: list[dict[str, Any]], tools: Any) -> Any:
        self.calls.append([dict(m) for m in messages])
        r = self.responses.pop(0)
        if isinstance(r, Exception):
            raise r
        return r


def resp(*blocks: Any, stop: str | None = None) -> NS:
    has_tool = any(b.type == "tool_use" for b in blocks)
    return NS(content=list(blocks), stop_reason=stop or ("tool_use" if has_tool else "end_turn"))


@pytest.fixture
def fake_tools(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, Any]]:
    """Replace tool execution with a recorder; a create records a realistic action like the real tool."""
    seen: list[tuple[str, Any]] = []

    def fake_execute(c: ToolContext, name: str, raw: Any) -> ToolOutput:
        seen.append((name, raw))
        if name == "create_expense":
            c.actions.append({"type": "transaction_created", "transaction": {
                "id": f"t{len(seen)}", "version": 1, "display_title": raw.get("title", "Expense"),
                "amount": raw["amount"], "currency": "INR", "occurred_on_local": "2026-12-20"}})
            return ToolOutput(json.dumps({"status": "saved"}))
        return ToolOutput(json.dumps({"status": "ok"}))

    monkeypatch.setattr(orchestrator, "execute", fake_execute)
    return seen


def run(llm: FakeLLM, c: ToolContext | None = None, history: list[dict[str, Any]] | None = None,
        msg: str = "hi", rounds: int = 6) -> orchestrator.TurnResult:
    return orchestrator.run_turn(llm=llm, ctx=c or ctx(), history=history or [], user_text=msg, context="ctx",
                                 max_rounds=rounds)


# ---------------------------------------------------------------- the loop

def test_clear_expense_is_executed_and_reply_returned(fake_tools: list[Any]) -> None:
    llm = FakeLLM(resp(tool_use("create_expense", {"amount": "500", "category": "Groceries", "title": "Groceries"})),
                  resp(text("Added ₹500 for groceries.")))
    r = run(llm, msg="I spent 500 on groceries today")
    assert fake_tools == [("create_expense", {"amount": "500", "category": "Groceries", "title": "Groceries"})]
    assert r.reply == "Added ₹500 for groceries." and r.actions[0]["type"] == "transaction_created"
    # second model call received the tool result, tied to the tool_use id
    last = llm.calls[1][-1]
    assert last["role"] == "user" and last["content"][0]["tool_use_id"] == "tu1"


def test_missing_amount_asks_and_runs_no_tool(fake_tools: list[Any]) -> None:
    r = run(FakeLLM(resp(text("How much did you spend on groceries?"))), msg="I bought groceries")
    assert fake_tools == [] and r.actions == [] and "How much" in r.reply


def test_multiple_expenses_in_one_message_return_results_in_one_user_turn(fake_tools: list[Any]) -> None:
    llm = FakeLLM(resp(tool_use("create_expense", {"amount": "500", "title": "Groceries"}, "a"),
                       tool_use("create_expense", {"amount": "200", "title": "Snacks"}, "b")),
                  resp(text("Added both.")))
    r = run(llm)
    assert [n for n, _ in fake_tools] == ["create_expense", "create_expense"]
    results = llm.calls[1][-1]["content"]
    assert [b["tool_use_id"] for b in results] == ["a", "b"]
    assert len(r.actions) == 2


def test_follow_up_sees_previous_results_in_history() -> None:
    stored = [{"role": "user", "text": "I spent 500 on groceries"},
              {"role": "assistant", "text": "Added.", "note": "transaction_created: transaction_id=t9 version=1"}]
    h = orchestrator.build_history(stored, 12)
    llm = FakeLLM(resp(text("ok")))
    run(llm, history=h, msg="change that to 350")
    sent = llm.calls[0]
    assert sent[0] == {"role": "user", "content": "I spent 500 on groceries"}
    assert "transaction_id=t9" in sent[1]["content"] and sent[-1]["content"] == "change that to 350"


def test_history_always_starts_with_a_user_turn() -> None:
    h = orchestrator.build_history([{"role": "assistant", "text": "(deleted)"}, {"role": "user", "text": "hi"}], 12)
    assert h == [{"role": "user", "content": "hi"}]


def test_model_failure_after_a_save_still_reports_the_save(fake_tools: list[Any]) -> None:
    llm = FakeLLM(resp(tool_use("create_expense", {"amount": "500", "title": "Groceries"})),
                  LLMUnavailable("unreachable", "down"))
    r = run(llm)
    assert r.degraded and "Saved: Groceries (500 INR)" in r.reply
    assert r.actions[0]["type"] == "transaction_created"


def test_model_failure_before_anything_happened_is_an_error(fake_tools: list[Any]) -> None:
    with pytest.raises(LLMUnavailable):
        run(FakeLLM(LLMUnavailable("not_configured", "no key")))


def test_refusal_and_truncation_never_run_tools(fake_tools: list[Any]) -> None:
    r = run(FakeLLM(resp(text("..."), stop="refusal")))
    assert r.reply == orchestrator.REFUSAL_REPLY and fake_tools == []
    r = run(FakeLLM(resp(tool_use("create_expense", {"amount": "1"}), stop="max_tokens")))
    assert r.degraded and fake_tools == []


def test_tool_rounds_are_bounded(fake_tools: list[Any]) -> None:
    llm = FakeLLM(*[resp(tool_use("search_transactions", {}, f"x{i}")) for i in range(10)])
    r = run(llm, rounds=3)
    assert len(fake_tools) == 3 and r.stop == "max_rounds"


# ---------------------------------------------------------------- tool argument validation (no DB reached)

@pytest.mark.parametrize("args", [
    {},                                              # amount missing
    {"amount": "500", "user_id": "someone-else"},    # unknown/protected field
    {"amount": True},                                # not an amount
    {"amount": "500", "date": "20-12-2026"},         # bad date format
])
def test_create_expense_rejects_bad_arguments(args: dict[str, Any]) -> None:
    out = execute(ctx(), "create_expense", args)
    body = json.loads(out.content)
    assert out.is_error and body["error"] == "invalid_arguments"


@pytest.mark.parametrize("amount", ["250.555", "-5", "0", "abc", "1e5", "9999999999999999999"])
def test_create_expense_rejects_amounts_instead_of_rounding(amount: str) -> None:
    out = execute(ctx(), "create_expense", {"amount": amount})
    assert out.is_error and json.loads(out.content)["error"] in ("invalid_amount", "invalid_arguments")


def test_future_dates_and_unknown_tools_are_rejected() -> None:
    out = execute(ctx(), "create_expense", {"amount": "10", "date": "2027-01-05"})
    assert out.is_error and json.loads(out.content)["error"] == "future_date"
    out = execute(ctx(), "drop_database", {})
    assert out.is_error and json.loads(out.content)["error"] == "unknown_tool"


def test_update_and_delete_need_a_target_and_a_change() -> None:
    assert json.loads(execute(ctx(), "update_transaction", {"transaction_id": "x"}).content)["error"] \
        == "invalid_arguments"  # no new_* field
    assert json.loads(execute(ctx(), "delete_transaction", {}).content)["error"] == "target_required"


def test_summary_custom_period_validation() -> None:
    assert execute(ctx(), "get_spending_summary", {"period": "custom"}).is_error
    assert execute(ctx(), "get_spending_summary", {"period": "custom", "date_from": "2026-02-01",
                                                   "date_to": "2026-01-01"}).is_error
    assert execute(ctx(), "get_spending_summary", {"period": "this_month", "date_from": "2026-01-01"}).is_error


def test_float_amounts_keep_their_digits() -> None:
    assert tools._amount_input(250.5) == "250.5" and tools._amount_input(500) == "500"
    assert tools._amount_input(0.1) == "0.1"


# ---------------------------------------------------------------- deterministic periods

@pytest.mark.parametrize(("period", "today", "expected"), [
    ("today", date(2026, 12, 20), ("2026-12-20", "2026-12-20", "2026-12-19", "2026-12-19")),
    ("this_month", date(2026, 3, 31), ("2026-03-01", "2026-03-31", "2026-02-01", "2026-02-28")),
    ("last_month", date(2026, 1, 15), ("2025-12-01", "2025-12-31", "2025-11-01", "2025-11-30")),
    ("this_week", date(2026, 12, 20), ("2026-12-14", "2026-12-20", "2026-12-07", "2026-12-13")),
    ("last_week", date(2026, 12, 20), ("2026-12-07", "2026-12-13", "2026-11-30", "2026-12-06")),
    ("this_year", date(2028, 2, 29), ("2028-01-01", "2028-02-29", "2027-01-01", "2027-02-28")),
    ("last_30_days", date(2026, 12, 20), ("2026-11-21", "2026-12-20", "2026-10-22", "2026-11-20")),
])
def test_period_bounds(period: str, today: date, expected: tuple[str, ...]) -> None:
    assert tuple(d.isoformat() for d in period_bounds(period, today)) == expected


def test_custom_period_compares_with_the_same_length_before() -> None:
    got = period_bounds("custom", date(2026, 12, 20), date(2026, 12, 1), date(2026, 12, 10))
    assert [d.isoformat() for d in got] == ["2026-12-01", "2026-12-10", "2026-11-21", "2026-11-30"]



def test_claimed_delete_without_tool_call_is_corrected_then_overruled(fake_tools: list[Any]) -> None:
    """Live finding: the real model said it had proposed a delete without calling the tool."""
    llm = FakeLLM(resp(text("I've proposed deleting Snacks. Tap Delete on the card.")),
                  resp(text("Done, I removed it.")))
    r = run(llm, msg="Delete my last expense.")
    assert r.reply == orchestrator.UNSUPPORTED_CLAIM_REPLY
    assert r.actions == [] and r.tool_calls == [] and fake_tools == []
    assert llm.calls[1][-1]["content"] == orchestrator.UNSUPPORTED_CLAIM_NUDGE


def test_claim_nudge_lets_the_model_make_the_real_call(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake_execute(c: ToolContext, name: str, raw: Any) -> ToolOutput:
        c.actions.append({"type": "confirm_delete", "action_id": "a1", "transaction": {}})
        return ToolOutput('{"status": "awaiting_user_confirmation"}')

    monkeypatch.setattr(orchestrator, "execute", fake_execute)
    llm = FakeLLM(resp(text("I've proposed deleting it.")),
                  resp(tool_use("delete_transaction", {"latest": True})),
                  resp(text("Tap Delete on the card to confirm.")))
    r = run(llm, msg="Delete my last expense.")
    assert r.tool_calls == ["delete_transaction"]
    assert r.reply == "Tap Delete on the card to confirm."


def test_questions_and_tool_backed_answers_are_not_flagged(fake_tools: list[Any]) -> None:
    assert run(FakeLLM(resp(text("Which lunch should I change?")))).reply == "Which lunch should I change?"
    llm = FakeLLM(resp(tool_use("create_expense", {"amount": "500"})), resp(text("Saved ₹500.")))
    assert run(llm).reply == "Saved ₹500."
