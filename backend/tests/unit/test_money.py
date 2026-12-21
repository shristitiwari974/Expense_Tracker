import pytest

from app.core.money import MAX_MINOR, MoneyError, from_minor, to_minor, validate_currency


@pytest.mark.parametrize(("amount", "minor"), [
    ("100", 10000), ("250.50", 25050), ("1000", 100000), ("0.01", 1), ("250.5", 25050),
    ("10.500", 1050),  # trailing zero beyond precision is exact, not rounding
    ("007.10", 710),
])
def test_inr_examples_are_exact(amount, minor):
    assert to_minor(amount, "INR") == minor


def test_round_trip_is_identity():
    for minor in (1, 9, 10, 99, 100, 25050, 123456789, MAX_MINOR):
        assert to_minor(from_minor(minor, "INR"), "INR") == minor


@pytest.mark.parametrize("bad", ["250.505", "0.001", "1.999"])
def test_extra_precision_is_rejected_not_rounded(bad):
    with pytest.raises(MoneyError):
        to_minor(bad, "INR")


@pytest.mark.parametrize("bad", ["0", "0.00", "-5", "+5", "1e3", "1,000", " ", "", "abc", "1.2.3", "NaN", "Infinity",
                                 ".5", "5.", "１００"])
def test_invalid_inputs(bad):
    with pytest.raises(MoneyError):
        to_minor(bad, "INR")


def test_non_string_rejected():
    with pytest.raises(MoneyError):
        to_minor(10.5, "INR")  # type: ignore[arg-type]


def test_overflow_and_max():
    assert to_minor("9999999999999.99", "INR") == MAX_MINOR
    with pytest.raises(MoneyError):
        to_minor("10000000000000.00", "INR")
    with pytest.raises(MoneyError):
        to_minor("99999999999999999", "INR")


def test_currency_exponents():
    assert to_minor("500", "JPY") == 500
    with pytest.raises(MoneyError):
        to_minor("500.5", "JPY")
    assert to_minor("1.234", "KWD") == 1234
    assert from_minor(1234, "KWD") == "1.234"
    assert from_minor(5, "INR") == "0.05"
    assert from_minor(500, "JPY") == "500"


def test_float_classic_trap_is_exact():
    # 0.1 + 0.2 != 0.3 in binary floating point; integer minor units are exact.
    assert to_minor("0.10", "INR") + to_minor("0.20", "INR") == to_minor("0.30", "INR")


def test_currency_validation():
    assert validate_currency(" inr ") == "INR"
    for bad in ("XXX", "RS", "₹", "", "INRR"):
        with pytest.raises(MoneyError):
            validate_currency(bad)
