"""Voice notes to text (POST /ai/transcribe). Nothing is saved and the audio is never stored or logged.

The browser records the voice note, converts it to 16 kHz mono 16-bit PCM WAV (the same format from every
browser, including Safari and Firefox) and sends it here. The audio goes to a multimodal model that accepts
audio (settings.ai_audio_model) with an instruction to transcribe only. The app then sends the transcript
to the assistant like a typed message, so all the usual checks apply.
"""

from __future__ import annotations

import base64
import binascii
import re
import struct
from typing import Any, Protocol

from app.ai.llm import LLMUnavailable, call_provider, make_client
from app.config import Settings
from app.core.errors import AppError, PayloadTooLarge, ValidationFailed

MAX_TRANSCRIPT_CHARS = 2000  # the chat message limit

PROMPT = (
    "Transcribe this voice note exactly as spoken. It is someone talking to their expense tracker, in English, "
    "Hindi or Hinglish. Write Hindi words in Roman letters (Hinglish), write numbers and amounts as digits "
    "(for example 450, not four hundred fifty) and keep currency words such as rupees. "
    "Reply with only the transcript: no quotes, labels or comments. If nothing intelligible is said, reply with "
    "an empty line."
)


class UnreadableAudio(AppError):
    status_code = 422
    code = "unreadable_audio"
    message = "We couldn't hear anything in that voice note. Please try again a little closer to the mic."


class AudioLLM(Protocol):
    def transcribe(self, wav: bytes) -> str:
        """Return the transcript text (or raise LLMUnavailable)."""
        ...


class NvidiaAudioLLM:
    def __init__(self, settings: Settings):
        self._settings = settings
        self._client: Any = None

    def transcribe(self, wav: bytes) -> str:
        if self._client is None:
            self._client = make_client(self._settings)
        client, model = self._client, self._settings.ai_audio_model
        content = [{"type": "text", "text": PROMPT},
                   {"type": "input_audio", "input_audio": {"data": base64.b64encode(wav).decode(), "format": "wav"}}]
        r = call_provider(lambda: client.chat.completions.create(
            model=model, messages=[{"role": "user", "content": content}], temperature=0, max_tokens=800,
            extra_body={"chat_template_kwargs": {"enable_thinking": False}},
        ))
        if not r.choices:
            raise LLMUnavailable("provider_error", "The AI service returned an empty answer. Please try again.")
        return r.choices[0].message.content or ""


def wav_duration_seconds(data: bytes) -> float:
    """Duration of a PCM WAV file; raises ValidationFailed if it isn't one."""
    bad = ValidationFailed(details={"data_base64": ["The audio must be a PCM WAV file."]})
    if len(data) < 44 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        raise bad
    pos, byte_rate, data_len = 12, 0, 0
    while pos + 8 <= len(data):
        chunk, size = data[pos:pos + 4], struct.unpack("<I", data[pos + 4:pos + 8])[0]
        if chunk == b"fmt " and size >= 16:
            fmt, channels, rate, byte_rate = struct.unpack("<HHII", data[pos + 8:pos + 20])
            if fmt != 1 or channels not in (1, 2) or not 8000 <= rate <= 48000:
                raise bad
        elif chunk == b"data":
            data_len = min(size, len(data) - pos - 8)
            break
        pos += 8 + size + (size & 1)
    if not byte_rate or not data_len:
        raise bad
    return data_len / byte_rate


def decode_audio(data_base64: str, *, max_bytes: int, max_seconds: int) -> bytes:
    try:
        data = base64.b64decode(data_base64.strip(), validate=True)
    except (binascii.Error, ValueError) as e:
        raise ValidationFailed(details={"data_base64": ["Not valid base64."]}) from e
    if len(data) > max_bytes:
        raise PayloadTooLarge(f"Voice notes can be at most {max_seconds // 60} minutes long.")
    seconds = wav_duration_seconds(data)
    if seconds > max_seconds + 1:
        raise PayloadTooLarge(f"Voice notes can be at most {max_seconds // 60} minutes long.")
    if seconds < 0.3:
        raise UnreadableAudio("That voice note was too short. Hold on a moment longer and try again.")
    return data


_LABEL = re.compile(r"^\s*(transcript(ion)?|text)\s*:\s*", re.I)
_THINK = re.compile(r"<think>.*?</think>", re.S | re.I)
_NOTHING = re.compile(r"^[\s.\-–—…]*$|^\(?\[?\s*(silence|no speech|inaudible|no audio|empty)\s*\]?\)?\.?$", re.I)


def clean_transcript(text: str) -> str:
    """The model's answer, minus wrapping it was told not to add. Empty when nothing was said."""
    t = _THINK.sub("", text).strip()
    t = _LABEL.sub("", t).strip()
    if len(t) >= 2 and t[0] == t[-1] and t[0] in "\"'“”":
        t = t[1:-1].strip()
    t = " ".join(t.split())
    if _NOTHING.match(t):
        return ""
    return t[:MAX_TRANSCRIPT_CHARS]


def transcribe(llm: AudioLLM, wav: bytes) -> str:
    text = clean_transcript(llm.transcribe(wav))
    if not text:
        raise UnreadableAudio()
    return text
