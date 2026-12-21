"""Translation between the orchestrator's blocks and NVIDIA's OpenAI-compatible format (no network)."""

from __future__ import annotations

import json
from types import SimpleNamespace as NS

import pytest

from app.ai.llm import LLMUnavailable, NvidiaLLM, from_openai_response, to_openai_messages, to_openai_tools
from app.ai.tools import TOOL_DEFINITIONS
from app.config import Settings

pytestmark = pytest.mark.unit


def test_messages_round_trip_tool_calls_and_results() -> None:
    system = [{"type": "text", "text": "rules"}, {"type": "text", "text": "today"}]
    msgs = [
        {"role": "user", "content": "500 on groceries"},
        {"role": "assistant", "content": [{"type": "tool_use", "id": "c1", "name": "create_expense",
                                           "input": {"amount": "500"}}]},
        {"role": "user", "content": [{"type": "tool_result", "tool_use_id": "c1", "content": '{"status":"saved"}'},
                                     {"type": "tool_result", "tool_use_id": "c2", "content": "{}", "is_error": True}]},
    ]
    out = to_openai_messages(system, msgs)
    assert out[0] == {"role": "system", "content": "rules\n\ntoday"}
    assert out[1] == {"role": "user", "content": "500 on groceries"}
    assert out[2]["role"] == "assistant" and out[2]["content"] is None
    assert out[2]["tool_calls"][0]["function"] == {"name": "create_expense", "arguments": '{"amount": "500"}'}
    assert out[3] == {"role": "tool", "tool_call_id": "c1", "content": '{"status":"saved"}'}
    assert out[4]["content"].startswith("ERROR: ")


def test_tools_keep_their_schemas() -> None:
    t = to_openai_tools(TOOL_DEFINITIONS)
    assert [x["function"]["name"] for x in t] == [d["name"] for d in TOOL_DEFINITIONS]
    assert t[0]["function"]["parameters"]["required"] == ["amount"]


def _resp(content: str | None, calls: list[tuple[str, str, str]], finish: str) -> NS:
    tcs = [NS(id=i, function=NS(name=n, arguments=a)) for i, n, a in calls]
    return NS(choices=[NS(message=NS(content=content, tool_calls=tcs or None), finish_reason=finish)], model="m",
              usage=None)


def test_response_with_tool_calls() -> None:
    r = from_openai_response(_resp(None, [("a", "create_expense", '{"amount": "500"}'),
                                          ("b", "create_expense", "not json")], "tool_calls"))
    assert r.stop_reason == "tool_use"
    assert r.content[0] == {"type": "tool_use", "id": "a", "name": "create_expense", "input": {"amount": "500"}}
    assert "__unparseable_arguments__" in r.content[1]["input"]  # will be rejected by argument validation


@pytest.mark.parametrize(("finish", "stop"), [("stop", "end_turn"), ("length", "max_tokens"),
                                              ("content_filter", "refusal")])
def test_finish_reasons(finish: str, stop: str) -> None:
    assert from_openai_response(_resp("hi", [], finish)).stop_reason == stop


def test_missing_key_is_reported_as_not_configured() -> None:
    llm = NvidiaLLM(Settings(nvidia_api_key="", mongodb_uri=""))
    with pytest.raises(LLMUnavailable) as e:
        llm.respond(system=[{"type": "text", "text": "x"}], messages=[{"role": "user", "content": "hi"}], tools=[])
    assert e.value.reason == "not_configured"
    assert json.dumps(e.value.message)  # safe, plain message
