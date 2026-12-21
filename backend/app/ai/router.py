"""AI assistant HTTP API.

  POST /ai/chat                     one user message -> reply + action cards (Idempotency-Key required)
  POST /ai/actions/{id}/confirm     the user's tap that actually deletes a proposed transaction
  POST /ai/actions/{id}/cancel      dismiss a proposed deletion
  POST /ai/extract                  read a receipt / invoice (image or PDF) into a suggested expense; saves nothing
  POST /ai/transcribe               turn a recorded voice note (WAV) into text; saves nothing

Identity comes only from the bearer token; the request body cannot name a user.
"""

from __future__ import annotations

from functools import lru_cache
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Header
from pydantic import Field

from app.accounts import service as accounts
from app.ai import extract as extractor
from app.ai import store
from app.ai import transcribe as transcriber
from app.ai.llm import LLM, LLMUnavailable, NvidiaLLM
from app.ai.orchestrator import build_history, context_block, history_note, run_turn
from app.ai.tools import ToolContext
from app.config import get_settings
from app.core import ratelimit
from app.core.api import Auth, ResponseModel, StrictModel
from app.core.errors import ServiceUnavailable
from app.core.logging import log_event
from app.core.util import local_date, utcnow
from app.ledger import categories

router = APIRouter(prefix="/ai", tags=["ai"])

ChatKey = Annotated[str, Header(alias="Idempotency-Key", min_length=8, max_length=80, pattern=r"^[A-Za-z0-9_\-:.]+$",
                                description="Client-generated unique key per message; a retry reuses it")]


@lru_cache
def _default_llm() -> LLM:
    return NvidiaLLM(get_settings())


def get_llm() -> LLM:
    """FastAPI dependency; tests override it with a scripted fake."""
    return _default_llm()


LLMDep = Annotated[LLM, Depends(get_llm)]


@lru_cache
def _default_doc_llm() -> extractor.DocumentLLM:
    return extractor.NvidiaDocumentLLM(get_settings())


def get_doc_llm() -> extractor.DocumentLLM:
    """FastAPI dependency; tests override it with a fake."""
    return _default_doc_llm()


DocLLMDep = Annotated[extractor.DocumentLLM, Depends(get_doc_llm)]


@lru_cache
def _default_audio_llm() -> transcriber.AudioLLM:
    return transcriber.NvidiaAudioLLM(get_settings())


def get_audio_llm() -> transcriber.AudioLLM:
    """FastAPI dependency; tests override it with a fake."""
    return _default_audio_llm()


AudioLLMDep = Annotated[transcriber.AudioLLM, Depends(get_audio_llm)]


class ChatIn(StrictModel):
    message: str = Field(min_length=1, max_length=2000)
    conversation_id: str | None = Field(default=None, max_length=64)


class ChatOut(ResponseModel):
    conversation_id: str
    reply: str
    actions: list[dict[str, Any]]
    degraded: bool = False
    idempotent_replay: bool = False


class ActionOut(ResponseModel):
    status: str
    transaction_id: str | None = None
    already_done: bool = False


class AIUnavailable(ServiceUnavailable):
    code = "ai_unavailable"


class ExtractIn(StrictModel):
    kind: Literal["image", "pdf"]
    mime_type: Literal["image/jpeg", "image/png", "image/webp", "application/pdf"]
    data_base64: str = Field(min_length=1, description="The file, base64-encoded (max 6 MB decoded)")
    filename: str | None = Field(default=None, max_length=255, description="Shown back to nobody; optional")


class ExtractItem(ResponseModel):
    description: str
    amount: str | None


class ExtractCategory(ResponseModel):
    id: str
    name: str


class ExtractOut(ResponseModel):
    document_type: Literal["receipt", "invoice", "other"]
    merchant: str | None
    title: str | None
    date: str | None
    currency: str
    total: str | None
    items: list[ExtractItem]
    suggested_category: ExtractCategory | None
    payment_method_hint: str | None
    confidence: Literal["high", "medium", "low"]
    warnings: list[str]


@router.post("/chat", response_model=ChatOut, summary="Send one message to the assistant")
def chat(body: ChatIn, key: ChatKey, auth: Auth, llm: LLMDep) -> ChatOut:
    settings = get_settings()
    user_id = auth.user_id
    req_hash = store.request_hash(body.conversation_id, body.message)
    replay = store.find_turn(user_id, key, req_hash)
    if replay is not None:
        return ChatOut(**{**replay, "idempotent_replay": True})
    ratelimit.hit("ai_chat", user_id, limit=settings.ai_messages_per_user_per_minute, window_seconds=60)

    conv = store.get_or_create_conversation(user_id, body.conversation_id)
    prefs = auth.user["preferences"]
    tz, currency = prefs["timezone"], prefs["currency"]
    ctx = ToolContext(auth=auth, conversation_id=conv["_id"], turn_key=key, today=local_date(utcnow(), tz),
                      tz=tz, currency=currency)
    cat_names = [c["name"] for c in categories.list_categories(user_id, "expense", include_archived=False)]
    acc_names = [a["name"] for a in accounts.list_accounts(user_id, include_inactive=False)]
    history = build_history(conv.get("messages", []), settings.ai_history_messages)
    try:
        result = run_turn(llm=llm, ctx=ctx, history=history, user_text=body.message,
                          context=context_block(ctx, cat_names, acc_names), max_rounds=settings.ai_max_tool_rounds)
    except LLMUnavailable as e:
        raise AIUnavailable(e.message, details={"reason": e.reason}) from e

    store.append_messages(user_id, conv["_id"], [
        {"role": "user", "text": body.message},
        {"role": "assistant", "text": result.reply, "note": history_note(result.actions)},
    ])
    log_event("ai.turn_completed", user_id=user_id, tools=result.tool_calls, stop=result.stop,
              degraded=result.degraded, actions=[a["type"] for a in result.actions])
    response = {"conversation_id": conv["_id"], "reply": result.reply, "actions": result.actions,
                "degraded": result.degraded}
    stored = store.save_turn(user_id, key, req_hash, conv["_id"], response)
    return ChatOut(**stored)


@router.post("/actions/{action_id}/confirm", response_model=ActionOut,
             summary="Confirm a deletion the assistant proposed (this is what actually deletes)")
def confirm_action(action_id: str, auth: Auth) -> ActionOut:
    return ActionOut(**store.confirm_pending(auth, action_id))


@router.post("/actions/{action_id}/cancel", response_model=ActionOut, summary="Dismiss a proposed deletion")
def cancel_action(action_id: str, auth: Auth) -> ActionOut:
    return ActionOut(**store.cancel_pending(auth.user_id, action_id))


@router.post("/extract", response_model=ExtractOut,
             summary="Read a receipt or invoice (image or PDF) into suggested expense fields; nothing is saved")
def extract_document(body: ExtractIn, auth: Auth, llm: DocLLMDep) -> ExtractOut:
    settings = get_settings()
    user_id = auth.user_id
    ratelimit.hit("ai_extract", user_id, limit=settings.ai_extract_per_user_per_minute, window_seconds=60)
    data = extractor.decode_upload(body.kind, body.mime_type, body.data_base64, settings.ai_extract_max_file_bytes)
    prefs = auth.user["preferences"]
    cats = [extractor.CategoryOption(id=c["_id"], name=c["name"])
            for c in categories.list_categories(user_id, "expense", include_archived=False)]
    try:
        result = extractor.extract(llm, kind=body.kind, mime_type=body.mime_type, data=data,
                                   today=local_date(utcnow(), prefs["timezone"]), currency=prefs["currency"],
                                   categories=cats)
    except LLMUnavailable as e:
        raise AIUnavailable(e.message, details={"reason": e.reason}) from e
    # Never log the document or what was read from it; only its shape.
    log_event("ai.extract_completed", user_id=user_id, kind=body.kind, size_bytes=len(data),
              document_type=result["document_type"], confidence=result["confidence"])
    return ExtractOut(**result)


class TranscribeIn(StrictModel):
    mime_type: Literal["audio/wav"]
    data_base64: str = Field(min_length=1, description="16 kHz mono PCM WAV, base64-encoded (max 2 minutes)")


class TranscribeOut(ResponseModel):
    text: str
    duration_seconds: float


@router.post("/transcribe", response_model=TranscribeOut, summary="Turn a voice note into text; nothing is saved")
def transcribe_voice(body: TranscribeIn, auth: Auth, llm: AudioLLMDep) -> TranscribeOut:
    settings = get_settings()
    ratelimit.hit("ai_transcribe", auth.user_id, limit=settings.ai_transcribe_per_user_per_minute, window_seconds=60)
    wav = transcriber.decode_audio(body.data_base64, max_bytes=settings.ai_transcribe_max_file_bytes,
                                   max_seconds=settings.ai_transcribe_max_seconds)
    seconds = round(transcriber.wav_duration_seconds(wav), 1)
    try:
        text = transcriber.transcribe(llm, wav)
    except LLMUnavailable as e:
        raise AIUnavailable(e.message, details={"reason": e.reason}) from e
    # The audio and the words are never logged; only their size.
    log_event("ai.transcribe_completed", user_id=auth.user_id, seconds=seconds, chars=len(text))
    return TranscribeOut(text=text, duration_seconds=seconds)
