"""Opt-in live check of the demo script with the REAL model (NVIDIA NIM) and the real tools.

Skipped unless RUN_LIVE_AI=1 and NVIDIA_API_KEY is configured. Uses the isolated test database like
every other integration test. Model answers vary, so this asserts only on what was stored.
Run:  RUN_LIVE_AI=1 python -m pytest -m live_ai -s
"""

from __future__ import annotations

import os
from typing import Any

import pytest

from app.config import get_settings
from tests.conftest import User, key

pytestmark = [
    pytest.mark.live_ai,
    pytest.mark.skipif(os.environ.get("RUN_LIVE_AI") != "1" or not get_settings().nvidia_api_key,
                       reason="live model test: set RUN_LIVE_AI=1 and NVIDIA_API_KEY"),
]


def say(u: User, text: str, conv: str | None) -> dict[str, Any]:
    body: dict[str, Any] = {"message": text, **({"conversation_id": conv} if conv else {})}
    r = u.post("/api/v1/ai/chat", body, key=key())
    assert r.status_code == 200, r.text
    out = r.json()
    print(f"\nUSER: {text}\nAI:   {out['reply']}\nCARDS: {[a['type'] for a in out['actions']]}")
    return out


def live_expenses(u: User) -> list[dict[str, Any]]:
    return u.get("/api/v1/transactions", params={"type": "expense", "limit": 50}).json()["items"]


def test_demo_script_with_the_real_model(user: User) -> None:
    out = say(user, "I spent 500 on groceries today.", None)
    conv = out["conversation_id"]
    exp = live_expenses(user)
    assert [(e["amount_minor"], e["category"]["name"] if e["category"] else None) for e in exp] == [(50000, "Groceries")]

    say(user, "Also add 200 for snacks.", conv)
    assert sorted(e["amount_minor"] for e in live_expenses(user)) == [20000, 50000]

    out = say(user, "How much did I spend this month?", conv)
    summaries = [a for a in out["actions"] if a["type"] == "spending_summary"]
    assert summaries and summaries[-1]["net_spending_minor"] == 70000
    assert "700" in out["reply"]

    out = say(user, "Show my biggest expenses.", conv)
    assert any(a["type"] in ("spending_summary", "transactions_found") for a in out["actions"])

    say(user, "Change the snacks expense to 150.", conv)
    assert sorted(e["amount_minor"] for e in live_expenses(user)) == [15000, 50000]

    out = say(user, "Delete my last expense.", conv)
    cards = [a for a in out["actions"] if a["type"] == "confirm_delete"]
    assert len(cards) == 1 and len(live_expenses(user)) == 2  # proposed only
    r = user.post(f"/api/v1/ai/actions/{cards[0]['action_id']}/confirm")
    assert r.status_code == 200 and len(live_expenses(user)) == 1
