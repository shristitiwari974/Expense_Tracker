from datetime import date

import pytest
from pydantic import ValidationError

from app.ledger.audit import diff
from app.ledger.recurring import add_months, next_after
from app.ledger.schemas import RecurringCreate, TransactionCreate, TransactionPatch, TransferCreate
from app.users.router import PreferencesPatch, ProfilePatch


def rule(freq, start="2026-01-31", interval=1):
    return {"frequency": freq, "interval": interval, "start_date": start}


def test_monthly_clamps_to_month_end_and_keeps_anchor():
    r = rule("monthly")
    d = date(2026, 1, 31)
    seq = []
    for _ in range(4):
        d = next_after(d, r)
        seq.append(d.isoformat())
    assert seq == ["2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31"]


def test_leap_year_and_yearly():
    assert add_months(date(2024, 1, 31), 1, 31) == date(2024, 2, 29)
    assert next_after(date(2024, 2, 29), rule("yearly", "2024-02-29")) == date(2025, 2, 28)


def test_daily_weekly_interval():
    assert next_after(date(2026, 1, 1), rule("daily", "2026-01-01", 3)) == date(2026, 1, 4)
    assert next_after(date(2026, 1, 1), rule("weekly", "2026-01-01", 2)) == date(2026, 1, 15)


def test_audit_diff_reports_only_changes():
    before = {"amount_minor": 100, "category_id": "a", "tags": []}
    after = {"amount_minor": 150, "category_id": "a", "tags": []}
    assert diff(before, after) == {"amount_minor": {"old": 100, "new": 150}}


def test_transaction_schema_rejects_protected_and_unknown_fields():
    for field, value in (("user_id", "u"), ("is_deleted", True), ("refunded_minor", 5), ("version", 1),
                         ("idempotency_key", "x"), ("invoice_ref", "inv"), ("recurring_id", "r")):
        with pytest.raises(ValidationError):
            TransactionCreate(type="expense", amount="1", **{field: value})


def test_client_cannot_claim_server_sources():
    with pytest.raises(ValidationError):
        TransactionCreate(type="expense", amount="1", source="ai_agent")
    with pytest.raises(ValidationError):
        TransactionCreate(type="expense", amount="1", source="recurring")


def test_naive_datetimes_rejected():
    with pytest.raises(ValidationError):
        TransactionCreate(type="expense", amount="1", occurred_at="2026-01-01T10:00:00")
    assert TransactionCreate(type="expense", amount="1", occurred_at="2026-01-01T10:00:00+05:30").occurred_at


def test_patch_requires_version_and_blocks_transfer_type():
    with pytest.raises(ValidationError):
        TransactionPatch(amount="1")
    with pytest.raises(ValidationError):
        TransactionPatch(version=1, type="transfer")


def test_tags_validated_and_deduplicated():
    t = TransferCreate(amount="1", from_account_id="a", to_account_id="b", tags=["Trip", "trip", "goa-2026"])
    assert t.tags == ["Trip", "goa-2026"]
    with pytest.raises(ValidationError):
        TransferCreate(amount="1", from_account_id="a", to_account_id="b", tags=["$where"])


def test_recurring_dates_validated():
    with pytest.raises(ValidationError):
        RecurringCreate(type="expense", amount="1", title="Rent", frequency="monthly", start_date="2026-02-01",
                        end_date="2026-01-01")
    with pytest.raises(ValidationError):
        RecurringCreate(type="transfer", amount="1", title="x", frequency="monthly", start_date="2026-02-01")


def test_preferences_validation():
    assert PreferencesPatch(currency="inr").currency == "INR"
    assert PreferencesPatch(input_languages=["hinglish", "en", "hinglish"]).input_languages == ["hinglish", "en"]
    for bad in ({"currency": "XYZ"}, {"timezone": "Nowhere/City"}, {"ui_language": "hinglish"},
                {"notifications": {"security_alerts_email": False}}, {"theme": "neon"}, {"date_format": "%Y"}):
        with pytest.raises(ValidationError):
            PreferencesPatch(**bad)


def test_profile_validation():
    with pytest.raises(ValidationError):
        ProfilePatch(display_name="   ")
    with pytest.raises(ValidationError):
        ProfilePatch(email="new@example.com")  # email is not writable here
    assert ProfilePatch(display_name="  Asha\x00 ").display_name == "Asha"
