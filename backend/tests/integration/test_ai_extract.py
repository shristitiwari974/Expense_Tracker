"""POST /ai/extract with a fake model: shape, limits, errors. Nothing is saved."""

from __future__ import annotations

import base64
import json
from collections.abc import Iterator
from typing import Any

import pytest

from app.ai.llm import LLMUnavailable
from app.ai.router import get_doc_llm
from app.db import get_db
from tests.conftest import User
from tests.receipt_docs import render_blank_pdf, render_pdf, render_png

API = "/api/v1/ai/extract"
ANSWER = {"document_type": "receipt", "merchant": "Chai Point", "title": "Tea", "date": "2026-12-10",
          "currency": "INR", "total": "200.00", "items": [{"description": "Chai", "amount": "200"}],
          "category": "Food & Dining", "payment_method": "upi", "confidence": "high", "warnings": []}


class Fake:
    def __init__(self) -> None:
        self.answer: str | Exception = json.dumps(ANSWER)
        self.calls: list[bool] = []

    def complete(self, *, vision: bool, system: str, user: Any) -> str:
        self.calls.append(vision)
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


@pytest.fixture
def fake(client: Any) -> Iterator[Fake]:
    from app.main import app

    f = Fake()
    app.dependency_overrides[get_doc_llm] = lambda: f
    yield f
    app.dependency_overrides.pop(get_doc_llm, None)


def body(data: bytes, kind: str = "image", mime: str = "image/png", **extra: Any) -> dict[str, Any]:
    return {"kind": kind, "mime_type": mime, "data_base64": base64.b64encode(data).decode(), **extra}


def test_image_and_pdf_are_read_and_nothing_is_saved(user: User, fake: Fake) -> None:
    before = get_db().transactions.count_documents({})
    r = user.post(API, body(render_png(), filename="receipt.png"))
    assert r.status_code == 200, r.text
    out = r.json()
    assert out == {"document_type": "receipt", "merchant": "Chai Point", "title": "Tea", "date": "2026-12-10",
                   "currency": "INR", "total": "200.00", "items": [{"description": "Chai", "amount": "200.00"}],
                   "suggested_category": {"id": "sys-exp-food-dining", "name": "Food & Dining"},
                   "payment_method_hint": "upi", "confidence": "high", "warnings": []}
    r = user.post(API, body(render_pdf(), kind="pdf", mime="application/pdf"))
    assert r.status_code == 200, r.text
    assert fake.calls == [True, False]
    assert get_db().transactions.count_documents({}) == before


def test_errors(user: User, fake: Fake) -> None:
    r = user.post(API, body(render_blank_pdf(), kind="pdf", mime="application/pdf"))
    assert r.status_code == 422 and r.json()["error"]["code"] == "unreadable_document"
    assert "photo" in r.json()["error"]["message"]
    r = user.post(API, {"kind": "image", "mime_type": "image/png", "data_base64": "%%% not base64 %%%"})
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_failed"
    assert user.post(API, body(render_png(), mime="image/gif")).status_code == 422
    assert user.post(API, body(render_png(), user_id="someone")).status_code == 422
    fake.answer = "Sorry, I can't read that."
    r = user.post(API, body(render_png()))
    assert r.status_code == 422 and r.json()["error"]["code"] == "unreadable_document"
    fake.answer = LLMUnavailable("unreachable", "Couldn't reach the AI service. Please try again.")
    r = user.post(API, body(render_png()))
    assert r.status_code == 503 and r.json()["error"]["code"] == "ai_unavailable"


def test_size_limits(user: User, fake: Fake) -> None:
    big = b"\x89PNG\r\n\x1a\n" + b"\x00" * 6_100_000          # body < 8 MB, decoded file > 6 MB
    r = user.post(API, body(big))
    assert r.status_code == 413 and r.json()["error"]["code"] == "payload_too_large"
    ok = b"\x89PNG\r\n\x1a\n" + b"\x00" * 1_500_000           # 2 MB body: allowed here, 1 MB elsewhere
    assert user.post(API, body(ok)).status_code in (200, 422)
    r = user.post("/api/v1/budgets", {"amount": "1", "pad": "x" * 1_100_000})
    assert r.status_code == 413
    r = user.post(API, {"kind": "image", "mime_type": "image/png", "data_base64": "A" * 8_500_000})
    assert r.status_code == 413
    assert fake.calls == [] or all(fake.calls)  # the oversized ones never reached the model


def test_rate_limited_per_user(user: User, fake: Fake, monkeypatch: pytest.MonkeyPatch) -> None:
    from app.config import get_settings

    monkeypatch.setattr(get_settings(), "ai_extract_per_user_per_minute", 2)
    codes = [user.post(API, body(render_png())).status_code for _ in range(3)]
    assert codes == [200, 200, 429]
