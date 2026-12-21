import pytest

from app.core.logging import _sanitize, mask_email
from app.core.security import (
    generate_token,
    hash_password,
    hash_token,
    normalize_email,
    password_problems,
    verify_password,
)
from app.core.util import clean_text, decode_cursor, encode_cursor, name_key, valid_timezone


def test_password_hash_is_argon2id_and_verifies():
    h = hash_password("Correct-Horse-42-battery")
    assert h.startswith("$argon2id$")
    assert "Correct-Horse" not in h
    assert verify_password(h, "Correct-Horse-42-battery")
    assert not verify_password(h, "correct-horse-42-battery")
    assert not verify_password("not-a-hash", "x")


def test_password_hashes_are_salted():
    assert hash_password("Same-password-123") != hash_password("Same-password-123")


@pytest.mark.parametrize(("pw", "ok"), [
    ("short1!", False), ("password123", False), ("aaaaaaaaaaaa", False), ("Correct-Horse-42", True),
    ("x" * 129, False), ("मेरा-पासवर्ड-2024", True),
])
def test_password_policy(pw, ok):
    assert (password_problems(pw) == []) is ok


def test_password_must_not_contain_email_or_name():
    assert password_problems("priyanka-2024-x", email="priyanka@example.com")
    assert password_problems("SuperAsha-2024!", display_name="Asha")


def test_tokens_are_random_and_hashed():
    a, b = generate_token(), generate_token()
    assert a != b and len(a) >= 40
    assert hash_token(a) != a and len(hash_token(a)) == 64
    assert hash_token(a) == hash_token(a)


def test_email_normalization():
    assert normalize_email("  Asha.K+Bills@Example.COM ") == "asha.k+bills@example.com"


def test_log_sanitizer_redacts_secrets_and_masks_emails():
    assert _sanitize("password", "hunter2") == "[REDACTED]"
    assert _sanitize("refresh_token", "rt_abc") == "[REDACTED]"
    assert _sanitize("Authorization", "Bearer x") == "[REDACTED]"
    assert _sanitize("note", "mail asha@example.com") == "mail a***@example.com"
    assert mask_email("bob@x.io") == "b***@x.io"
    assert _sanitize("meta", {"token": "x", "ok": 1}) == {"token": "[REDACTED]", "ok": 1}


def test_clean_text_strips_controls_and_limits():
    assert clean_text("  hi\x00 there\n ", max_len=20) == "hi there"
    assert clean_text("   ", max_len=5) is None
    with pytest.raises(ValueError):
        clean_text("x" * 21, max_len=20)
    assert clean_text("<script>alert(1)</script>", max_len=100) == "<script>alert(1)</script>"  # stored as data


def test_name_key_is_case_and_space_insensitive():
    assert name_key("Food  &  Dining") == name_key("food & dining")


def test_timezones():
    assert valid_timezone("Asia/Kolkata")
    assert not valid_timezone("Mars/Base")
    assert not valid_timezone("../../etc/passwd")


def test_cursor_round_trip_and_garbage():
    assert decode_cursor(encode_cursor({"a": 1})) == {"a": 1}
    with pytest.raises(ValueError):
        decode_cursor("%%%not-base64")
