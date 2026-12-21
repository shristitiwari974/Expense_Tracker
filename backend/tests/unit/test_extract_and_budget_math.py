"""Receipt reading (normalisation, upload checks, PDF text) and budget maths - no database, no network."""

from __future__ import annotations

import base64
import json
from datetime import date
from typing import Any

import pytest

from app.ai import extract as ex
from app.budgets.service import budget_status, month_bounds, percent_used
from app.core.errors import PayloadTooLarge, ValidationFailed
from tests.receipt_docs import render_blank_pdf, render_pdf, render_png

TODAY = date(2026, 12, 21)
CATS = [ex.CategoryOption("sys-exp-food-dining", "Food & Dining"), ex.CategoryOption("c-1", "Gym")]


def norm(obj: Any, currency: str = "INR") -> dict[str, Any]:
    raw = obj if isinstance(obj, str) else json.dumps(obj)
    return ex.normalize(raw, today=TODAY, default_currency=currency, categories=CATS)


class FakeDocLLM:
    def __init__(self, answer: str):
        self.answer, self.calls = answer, []

    def complete(self, *, vision: bool, system: str, user: Any) -> str:
        self.calls.append({"vision": vision, "system": system, "user": user})
        return self.answer


GOOD = {"document_type": "receipt", "merchant": "Chai Point", "title": "Tea and snacks", "date": "2026-12-10",
        "currency": "INR", "total": "200.00", "items": [{"description": "Masala chai", "amount": "120"},
                                                        {"description": "Samosa", "amount": "80.00"}],
        "category": "food & dining", "payment_method": "UPI", "confidence": "high", "warnings": []}


# ---------------------------------------------------------------- normalisation

def test_good_answer_is_normalised() -> None:
    r = norm(GOOD)
    assert r == {"document_type": "receipt", "merchant": "Chai Point", "title": "Tea and snacks",
                 "date": "2026-12-10", "currency": "INR", "total": "200.00",
                 "items": [{"description": "Masala chai", "amount": "120.00"},
                           {"description": "Samosa", "amount": "80.00"}],
                 "suggested_category": {"id": "sys-exp-food-dining", "name": "Food & Dining"},
                 "payment_method_hint": "upi", "confidence": "high", "warnings": []}


def test_json_inside_code_fences_and_prose_is_found() -> None:
    assert norm("Sure! ```json\n" + json.dumps(GOOD) + "\n```")["total"] == "200.00"
    assert norm("Here you go: " + json.dumps(GOOD) + " hope it helps")["merchant"] == "Chai Point"


@pytest.mark.parametrize("raw", ["", "no json here", "[1, 2]", "{not json}", json.dumps({"document_type": "other"}),
                                 json.dumps({"merchant": None, "total": None, "items": []})])
def test_unusable_answers_are_unreadable(raw: str) -> None:
    with pytest.raises(ex.UnreadableDocument):
        norm(raw)


@pytest.mark.parametrize("value,currency,expected", [
    ("1,249.50", "INR", "1249.50"), ("₹ 1,24,999.00", "INR", "124999.00"), ("1.249,50", "EUR", "1249.50"),
    ("12,50", "EUR", "12.50"), ("1,249", "INR", "1249.00"), (450, "INR", "450.00"), (19.99, "USD", "19.99"),
    ("1200", "JPY", "1200"), ("1200.00", "JPY", "1200"), ("1.234", "KWD", "1.234"),
    ("12.345", "INR", None), ("12.5", "JPY", None), ("-5.00", "INR", None), ("0", "INR", None), ("abc", "INR", None),
    (None, "INR", None), (True, "INR", None), ("1.2.3", "INR", None),
])
def test_amounts_are_checked_against_the_currency(value: Any, currency: str, expected: str | None) -> None:
    assert ex.parse_amount(value, currency) == expected


def test_invalid_total_is_dropped_with_a_warning_and_confidence_lowered() -> None:
    r = norm({**GOOD, "currency": "JPY", "total": "12.50", "items": []})
    assert r["total"] is None and r["currency"] == "JPY" and r["confidence"] == "medium"
    assert any("JPY" in w for w in r["warnings"])


@pytest.mark.parametrize("value,ok", [("2026-12-10", True), ("2026-12-23", True), ("2026-12-24", False),
                                      ("2027-06-01", False), ("2026-02-30", False), ("1999-12-31", False),
                                      ("10/12/2026", False), (20261210, False)])
def test_dates_must_be_real_and_not_in_the_future(value: Any, ok: bool) -> None:
    r = norm({**GOOD, "date": value})
    assert (r["date"] == value) if ok else (r["date"] is None and r["warnings"])


def test_currency_fallbacks_and_unknown_category_and_payment() -> None:
    r = norm({**GOOD, "currency": "XYZ", "category": "Holidays", "payment_method": "crypto"})
    assert r["currency"] == "INR" and r["suggested_category"] is None and r["payment_method_hint"] is None
    assert any("assumed INR" in w for w in r["warnings"])
    r = norm({**GOOD, "currency": None}, currency="USD")
    assert r["currency"] == "USD" and r["total"] == "200.00"


def test_items_that_do_not_add_up_are_flagged_and_junk_is_cleaned() -> None:
    r = norm({**GOOD, "document_type": "bill", "confidence": "certain", "merchant": "  Chai\x00 Point  ",
              "items": [{"description": "A", "amount": "50"}, "junk", {"description": None, "amount": None}],
              "warnings": ["blurry", 7, "x" * 500]})
    assert r["document_type"] == "other" and r["confidence"] == "low" and r["merchant"] == "Chai Point"
    assert r["items"] == [{"description": "A", "amount": "50.00"}]
    assert any("add up" in w for w in r["warnings"]) and "blurry" in r["warnings"]
    assert all(len(w) <= 200 for w in r["warnings"])


# ---------------------------------------------------------------- upload checks

def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()


def test_decode_upload_accepts_valid_files_and_data_urls() -> None:
    png = render_png()
    assert ex.decode_upload("image", "image/png", b64(png), 6_000_000) == png
    assert ex.decode_upload("image", "image/png", "data:image/png;base64," + b64(png), 6_000_000) == png
    pdf = render_pdf()
    assert ex.decode_upload("pdf", "application/pdf", b64(pdf), 6_000_000) == pdf


@pytest.mark.parametrize("kind,mime,data", [
    ("image", "image/png", "!!!not base64!!!"),
    ("image", "image/png", "abc"),                                   # bad padding
    ("image", "image/jpeg", base64.b64encode(render_png()).decode()),  # content isn't a JPEG
    ("pdf", "image/png", base64.b64encode(render_pdf()).decode()),     # kind / mime mismatch
    ("image", "application/pdf", base64.b64encode(render_pdf()).decode()),
])
def test_decode_upload_rejects_bad_input(kind: Any, mime: str, data: str) -> None:
    with pytest.raises(ValidationFailed):
        ex.decode_upload(kind, mime, data, 6_000_000)


def test_decode_upload_enforces_the_size_limit() -> None:
    big = b"\x89PNG\r\n\x1a\n" + b"\x00" * 2000
    with pytest.raises(PayloadTooLarge):
        ex.decode_upload("image", "image/png", b64(big), 1000)
    assert ex.decode_upload("image", "image/png", b64(big), len(big)) == big


# ---------------------------------------------------------------- PDF text + full flow with a fake model

def test_pdf_text_extraction_and_scanned_pdf() -> None:
    text = ex.pdf_text(render_pdf())
    assert "CHAI POINT CAFE" in text and "TOTAL INR 200.00" in text
    with pytest.raises(ex.UnreadableDocument) as e:
        ex.pdf_text(render_blank_pdf())
    assert "photo" in e.value.message
    with pytest.raises(ex.UnreadableDocument):
        ex.pdf_text(b"%PDF-1.4\n garbage that is not a pdf")


def test_extract_pdf_goes_to_text_model_and_image_to_vision_model() -> None:
    llm = FakeDocLLM(json.dumps(GOOD))
    r = ex.extract(llm, kind="pdf", mime_type="application/pdf", data=render_pdf(), today=TODAY, currency="INR",
                   categories=CATS)
    assert r["total"] == "200.00"
    call = llm.calls[-1]
    assert call["vision"] is False and "CHAI POINT CAFE" in call["user"] and "Food & Dining" in call["system"]
    ex.extract(llm, kind="image", mime_type="image/png", data=render_png(), today=TODAY, currency="INR",
               categories=CATS)
    call = llm.calls[-1]
    assert call["vision"] is True
    assert call["user"][1]["image_url"]["url"].startswith("data:image/png;base64,iVBOR")


# ---------------------------------------------------------------- budget maths

def test_month_bounds() -> None:
    assert month_bounds(2026, 2) == (date(2026, 2, 1), date(2026, 2, 28))
    assert month_bounds(2028, 2) == (date(2028, 2, 1), date(2028, 2, 29))
    assert month_bounds(2026, 12) == (date(2026, 12, 1), date(2026, 12, 31))


@pytest.mark.parametrize("spent,amount,status,pct", [
    (0, 1000, "ok", "0.0"), (7999, 10000, "ok", "80.0"), (8000, 10000, "warning", "80.0"),
    (10000, 10000, "warning", "100.0"), (10001, 10000, "over", "100.0"), (15000, 10000, "over", "150.0"),
    (-500, 10000, "ok", "-5.0"), (1, 3, "ok", "33.3"), (2, 3, "ok", "66.7"),
])
def test_budget_status_thresholds(spent: int, amount: int, status: str, pct: str) -> None:
    assert budget_status(spent, amount) == status
    assert percent_used(spent, amount) == pct
