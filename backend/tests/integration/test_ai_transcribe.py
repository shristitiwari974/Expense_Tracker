"""POST /ai/transcribe with a fake model: WAV checks, limits, cleaning, errors. Nothing is saved."""

from __future__ import annotations

import base64
import struct
from collections.abc import Iterator
from typing import Any

import pytest

from app.ai.llm import LLMUnavailable
from app.ai.router import get_audio_llm
from app.ai.transcribe import clean_transcript, wav_duration_seconds
from app.db import get_db
from tests.conftest import User

API = "/api/v1/ai/transcribe"


def wav(seconds: float, rate: int = 16000) -> bytes:
    n = int(seconds * rate)
    pcm = b"\x00\x00" * n
    fmt = struct.pack("<HHIIHH", 1, 1, rate, rate * 2, 2, 16)
    return (b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVE" + b"fmt " + struct.pack("<I", 16) + fmt
            + b"data" + struct.pack("<I", len(pcm)) + pcm)


def body(data: bytes) -> dict[str, Any]:
    return {"mime_type": "audio/wav", "data_base64": base64.b64encode(data).decode()}


class Fake:
    def __init__(self) -> None:
        self.answer: str | Exception = "I spent 450 on dinner and 200 on a cab."
        self.calls = 0

    def transcribe(self, wav: bytes) -> str:
        self.calls += 1
        if isinstance(self.answer, Exception):
            raise self.answer
        return self.answer


@pytest.fixture
def fake(client: Any) -> Iterator[Fake]:
    from app.main import app

    f = Fake()
    app.dependency_overrides[get_audio_llm] = lambda: f
    yield f
    app.dependency_overrides.pop(get_audio_llm, None)


def test_voice_note_is_transcribed_and_nothing_is_saved(user: User, fake: Fake) -> None:
    before = get_db().transactions.count_documents({})
    r = user.post(API, body(wav(3.2)))
    assert r.status_code == 200, r.text
    assert r.json() == {"text": "I spent 450 on dinner and 200 on a cab.", "duration_seconds": 3.2}
    assert get_db().transactions.count_documents({}) == before


def test_requires_sign_in(client: Any, fake: Fake) -> None:
    assert client.post(API, json=body(wav(1))).status_code == 401
    assert fake.calls == 0


@pytest.mark.parametrize("data", [b"not audio at all, just some bytes" * 3, b"RIFF\x00\x00\x00\x00WAVEjunk" + b"\x00" * 40])
def test_rejects_non_wav(user: User, fake: Fake, data: bytes) -> None:
    r = user.post(API, body(data))
    assert r.status_code == 422 and r.json()["error"]["code"] == "validation_failed"
    assert fake.calls == 0


def test_rejects_bad_base64_and_other_mime(user: User, fake: Fake) -> None:
    assert user.post(API, {"mime_type": "audio/wav", "data_base64": "%%%"}).status_code == 422
    assert user.post(API, {**body(wav(1)), "mime_type": "audio/webm"}).status_code == 422
    assert fake.calls == 0


def test_too_short_and_too_long(user: User, fake: Fake) -> None:
    r = user.post(API, body(wav(0.1)))
    assert r.status_code == 422 and r.json()["error"]["code"] == "unreadable_audio"
    r = user.post(API, body(wav(125, rate=8000)))
    assert r.status_code == 413
    assert fake.calls == 0


def test_silence_is_reported_not_sent(user: User, fake: Fake) -> None:
    fake.answer = "[inaudible]"
    r = user.post(API, body(wav(2)))
    assert r.status_code == 422 and r.json()["error"]["code"] == "unreadable_audio"


def test_model_unavailable_is_503(user: User, fake: Fake) -> None:
    fake.answer = LLMUnavailable("busy", "The AI assistant is busy right now.")
    r = user.post(API, body(wav(2)))
    assert r.status_code == 503 and r.json()["error"]["code"] == "ai_unavailable"


def test_clean_transcript() -> None:
    assert clean_transcript('Transcript: "Spent 120 on tea."') == "Spent 120 on tea."
    assert clean_transcript("<think>hmm</think>\n  paid  300\nfor   groceries ") == "paid 300 for groceries"
    assert clean_transcript("  ...  ") == ""
    assert clean_transcript("(silence)") == ""
    assert len(clean_transcript("a" * 5000)) == 2000


def test_wav_duration() -> None:
    assert wav_duration_seconds(wav(2.5)) == pytest.approx(2.5)
