"""The single place the backend talks to the model provider: NVIDIA NIM (OpenAI-compatible API).

The orchestrator works with simple content blocks ({"type": "text"} / {"type": "tool_use"} and
{"type": "tool_result"}); this adapter translates them to and from the OpenAI chat-completions
format NVIDIA serves, so the provider can be swapped without touching the tools or the loop.
Tests replace the whole `LLM` with a scripted fake and never call the network.

Credentials: NVIDIA_API_KEY in backend/.env (or the environment). Never hard-coded, never logged.
"""

from __future__ import annotations

import json
import logging
from collections.abc import Callable
from types import SimpleNamespace
from typing import Any, Protocol

import openai

from app.config import Settings
from app.core.logging import log_event


class LLMUnavailable(Exception):
    """The model could not be reached or used. `reason` is safe to show; no secrets inside."""

    def __init__(self, reason: str, message: str):
        super().__init__(message)
        self.reason = reason
        self.message = message


class LLM(Protocol):
    def respond(self, *, system: list[dict[str, Any]], messages: list[dict[str, Any]],
                tools: list[dict[str, Any]]) -> Any:
        """Return an object with `.content` (text / tool_use blocks) and `.stop_reason`."""
        ...


def _get(b: Any, name: str) -> Any:
    return b.get(name) if isinstance(b, dict) else getattr(b, name, None)


def to_openai_messages(system: list[dict[str, Any]], messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = [{"role": "system", "content": "\n\n".join(s["text"] for s in system)}]
    for m in messages:
        content = m["content"]
        if isinstance(content, str):
            out.append({"role": m["role"], "content": content})
            continue
        if m["role"] == "user":  # tool results
            for b in content:
                if _get(b, "type") == "tool_result":
                    text = _get(b, "content")
                    out.append({"role": "tool", "tool_call_id": _get(b, "tool_use_id"),
                                "content": ("ERROR: " + text) if _get(b, "is_error") else text})
                elif _get(b, "type") == "text":
                    out.append({"role": "user", "content": _get(b, "text")})
            continue
        texts = [_get(b, "text") for b in content if _get(b, "type") == "text" and _get(b, "text")]
        calls = [{"id": _get(b, "id"), "type": "function",
                  "function": {"name": _get(b, "name"), "arguments": json.dumps(_get(b, "input") or {})}}
                 for b in content if _get(b, "type") == "tool_use"]
        msg: dict[str, Any] = {"role": "assistant", "content": "\n".join(texts) or None}
        if calls:
            msg["tool_calls"] = calls
        out.append(msg)
    return out


def to_openai_tools(tools: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [{"type": "function", "function": {"name": t["name"], "description": t["description"],
                                              "parameters": t["input_schema"]}} for t in tools]


_STOP = {"tool_calls": "tool_use", "length": "max_tokens", "content_filter": "refusal", "stop": "end_turn"}


def from_openai_response(r: Any) -> SimpleNamespace:
    choice = r.choices[0]
    msg = choice.message
    blocks: list[dict[str, Any]] = []
    if msg.content and msg.content.strip():
        blocks.append({"type": "text", "text": msg.content})
    for tc in msg.tool_calls or []:
        try:
            args = json.loads(tc.function.arguments or "{}")
        except json.JSONDecodeError:
            args = {"__unparseable_arguments__": (tc.function.arguments or "")[:200]}  # rejected by validation
        blocks.append({"type": "tool_use", "id": tc.id, "name": tc.function.name, "input": args})
    stop = _STOP.get(choice.finish_reason or "stop", "end_turn")
    if stop == "end_turn" and any(b["type"] == "tool_use" for b in blocks):
        stop = "tool_use"
    return SimpleNamespace(content=blocks, stop_reason=stop, model=getattr(r, "model", None),
                           usage=getattr(r, "usage", None))


def make_client(settings: Settings) -> openai.OpenAI:
    if not settings.nvidia_api_key:
        raise LLMUnavailable("not_configured", "The AI assistant isn't set up on the server yet.")
    return openai.OpenAI(base_url=settings.ai_base_url, api_key=settings.nvidia_api_key,
                         timeout=settings.ai_request_timeout_seconds, max_retries=2)


def call_provider(fn: Callable[[], Any]) -> Any:
    """Run one provider request, turning every provider failure into LLMUnavailable (no secrets logged)."""
    try:
        return fn()
    except (openai.AuthenticationError, openai.PermissionDeniedError) as e:
        log_event("ai.provider_auth_failed", level=logging.ERROR, status=getattr(e, "status_code", None))
        raise LLMUnavailable("not_configured", "The AI service rejected the server's API key.") from e
    except openai.RateLimitError as e:
        log_event("ai.provider_rate_limited", level=logging.WARNING)
        raise LLMUnavailable("busy", "The AI assistant is busy right now. Please try again shortly.") from e
    except openai.APIConnectionError as e:  # includes timeouts
        log_event("ai.provider_unreachable", level=logging.WARNING, exc_type=type(e).__name__)
        raise LLMUnavailable("unreachable", "Couldn't reach the AI service. Please try again.") from e
    except openai.APIStatusError as e:
        log_event("ai.provider_error", level=logging.ERROR, status=e.status_code)
        raise LLMUnavailable("provider_error", "The AI service returned an error. Please try again.") from e
    except openai.OpenAIError as e:
        log_event("ai.provider_error", level=logging.ERROR, exc_type=type(e).__name__)
        raise LLMUnavailable("provider_error", "The AI service returned an error. Please try again.") from e


class NvidiaLLM:
    def __init__(self, settings: Settings):
        self.model = settings.ai_model
        self._settings = settings
        self._client: openai.OpenAI | None = None

    def _get_client(self) -> openai.OpenAI:
        if self._client is None:
            self._client = make_client(self._settings)
        return self._client

    def respond(self, *, system: list[dict[str, Any]], messages: list[dict[str, Any]],
                tools: list[dict[str, Any]]) -> Any:
        client = self._get_client()
        r = call_provider(lambda: client.chat.completions.create(
            model=self.model,
            messages=to_openai_messages(system, messages),  # type: ignore[arg-type]
            tools=to_openai_tools(tools),  # type: ignore[arg-type]
            tool_choice="auto",
            temperature=self._settings.ai_temperature,
            max_tokens=self._settings.ai_max_output_tokens,
        ))
        if not r.choices:
            raise LLMUnavailable("provider_error", "The AI service returned an empty answer. Please try again.")
        out = from_openai_response(r)
        usage = out.usage
        log_event("ai.model_call", model=out.model or self.model, stop_reason=out.stop_reason,
                  input_tokens=getattr(usage, "prompt_tokens", None),
                  output_tokens=getattr(usage, "completion_tokens", None))
        return out
