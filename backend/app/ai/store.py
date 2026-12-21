"""Persistence for the AI assistant: short conversation history, chat-request replay records, and the
deletions waiting for the user's tap. Everything is keyed by the authenticated user's id."""

from __future__ import annotations

import hashlib
import json
from datetime import timedelta
from typing import Any

from pymongo import ReturnDocument
from pymongo.errors import DuplicateKeyError

from app.auth.service import AuthContext
from app.core import lifecycle
from app.core.errors import AppError, Conflict, NotFound
from app.core.logging import log_event
from app.core.util import new_id, utcnow
from app.db import get_db

MAX_STORED_MESSAGES = 40
PENDING_TTL_SECONDS = 600


# ---------------------------------------------------------------- conversations

def get_or_create_conversation(user_id: str, conversation_id: str | None) -> dict[str, Any]:
    db = get_db()
    if conversation_id:
        doc = db.ai_conversations.find_one({"_id": conversation_id, "user_id": user_id})
        if not doc:
            raise NotFound("Conversation not found.")
        return doc
    now = utcnow()
    doc = {"_id": new_id(), "user_id": user_id, "messages": [], "created_at": now, "updated_at": now}
    db.ai_conversations.insert_one(doc)
    return doc


def append_messages(user_id: str, conversation_id: str, messages: list[dict[str, Any]]) -> None:
    now = utcnow()
    for m in messages:
        m.setdefault("at", now)
    get_db().ai_conversations.update_one(
        {"_id": conversation_id, "user_id": user_id},
        {"$push": {"messages": {"$each": messages, "$slice": -MAX_STORED_MESSAGES}}, "$set": {"updated_at": now}})


# ---------------------------------------------------------------- chat-request replay (idempotency)

def request_hash(conversation_id: str | None, message: str) -> str:
    return hashlib.sha256(json.dumps([conversation_id, message]).encode()).hexdigest()


def _turn_id(user_id: str, key: str) -> str:
    return f"{user_id}:{key}"


def find_turn(user_id: str, key: str, req_hash: str) -> dict[str, Any] | None:
    doc = get_db().ai_turns.find_one({"_id": _turn_id(user_id, key), "user_id": user_id})
    if not doc:
        return None
    if doc["request_hash"] != req_hash:
        raise Conflict("This Idempotency-Key was already used for a different message.", code="idempotency_key_reused")
    return doc["response"]


def save_turn(user_id: str, key: str, req_hash: str, conversation_id: str, response: dict[str, Any]
              ) -> dict[str, Any]:
    """Store the answer; if a concurrent duplicate stored one first, return that one instead."""
    db = get_db()
    try:
        db.ai_turns.insert_one({"_id": _turn_id(user_id, key), "user_id": user_id, "conversation_id": conversation_id,
                                "request_hash": req_hash, "response": response, "created_at": utcnow()})
        return response
    except DuplicateKeyError:
        existing = find_turn(user_id, key, req_hash)
        return existing or response


# ---------------------------------------------------------------- deletions awaiting confirmation

def create_pending_delete(user_id: str, conversation_id: str, transaction_id: str, version: int) -> tuple[str, int]:
    now = utcnow()
    action_id = new_id()
    get_db().ai_pending_actions.insert_one({
        "_id": action_id, "user_id": user_id, "conversation_id": conversation_id, "kind": "delete_transaction",
        "transaction_id": transaction_id, "expected_version": version, "status": "pending",
        "created_at": now, "expires_at": now + timedelta(seconds=PENDING_TTL_SECONDS)})
    log_event("ai.delete_proposed", user_id=user_id, transaction_id=transaction_id)
    return action_id, PENDING_TTL_SECONDS


def _owned_action(user_id: str, action_id: str) -> dict[str, Any]:
    doc = get_db().ai_pending_actions.find_one({"_id": action_id, "user_id": user_id})
    if not doc:
        raise NotFound("This confirmation was not found.")
    return doc


def confirm_pending(auth: AuthContext, action_id: str) -> dict[str, Any]:
    """Run a proposed deletion after the user's explicit tap. Safe to tap twice: a finished action
    returns its result again. Uses the version read when the deletion was proposed, so an entry that
    was edited in the meantime is not deleted (the user must look at it again)."""
    from app.ai.tools import ai_actor
    from app.ledger import transactions as ledger

    db = get_db()
    doc = _owned_action(auth.user_id, action_id)
    if doc["status"] == "done":
        return {"status": "deleted", "transaction_id": doc["transaction_id"], "already_done": True}
    if doc["status"] == "cancelled":
        raise Conflict("This deletion was cancelled.", code="action_cancelled")
    now = utcnow()
    claimed = db.ai_pending_actions.find_one_and_update(
        {"_id": action_id, "user_id": auth.user_id, "status": "pending", "expires_at": {"$gt": now}},
        {"$set": {"status": "executing", "updated_at": now}}, return_document=ReturnDocument.AFTER)
    if not claimed:
        fresh = _owned_action(auth.user_id, action_id)
        if fresh["status"] == "done":
            return {"status": "deleted", "transaction_id": fresh["transaction_id"], "already_done": True}
        if fresh["status"] == "executing":
            raise Conflict("This deletion is already in progress.", code="action_in_progress")
        raise Conflict("This confirmation has expired. Ask again to delete it.", code="action_expired")
    try:
        deleted = ledger.delete(auth, claimed["transaction_id"], claimed["expected_version"], with_refunds=False,
                                actor=ai_actor(auth))
    except AppError:
        db.ai_pending_actions.update_one({"_id": action_id}, {"$set": {"status": "failed", "updated_at": utcnow()}})
        raise
    except Exception:
        # Unknown outcome (e.g. the database went away): allow the user to try again.
        db.ai_pending_actions.update_one({"_id": action_id}, {"$set": {"status": "pending", "updated_at": utcnow()}})
        raise
    db.ai_pending_actions.update_one({"_id": action_id}, {"$set": {"status": "done", "updated_at": utcnow()}})
    append_messages(auth.user_id, claimed["conversation_id"], [{
        "role": "assistant", "text": "(The user confirmed; transaction deleted.)",
        "note": f"deleted transaction_id={deleted['_id']}"}])
    log_event("ai.delete_confirmed", user_id=auth.user_id, transaction_id=deleted["_id"])
    return {"status": "deleted", "transaction_id": deleted["_id"], "already_done": False}


def cancel_pending(user_id: str, action_id: str) -> dict[str, Any]:
    db = get_db()
    doc = _owned_action(user_id, action_id)
    if doc["status"] == "pending":
        db.ai_pending_actions.update_one({"_id": action_id, "status": "pending"},
                                         {"$set": {"status": "cancelled", "updated_at": utcnow()}})
        append_messages(user_id, doc["conversation_id"], [{"role": "assistant",
                                                            "text": "(The user cancelled the deletion.)"}])
        return {"status": "cancelled"}
    return {"status": doc["status"]}


# ---------------------------------------------------------------- data export / account deletion

def _exporter(user_id: str):  # noqa: ANN202
    db = get_db()
    yield "ai_conversations", db.ai_conversations.find({"user_id": user_id}).sort("created_at", 1)


def _deleter(user_id: str) -> dict[str, int]:
    db = get_db()
    return {
        "ai_pending_actions": db.ai_pending_actions.delete_many({"user_id": user_id}).deleted_count,
        "ai_turns": db.ai_turns.delete_many({"user_id": user_id}).deleted_count,
        "ai_conversations": db.ai_conversations.delete_many({"user_id": user_id}).deleted_count,
    }


lifecycle.register("ai", exporter=_exporter, deleter=_deleter, order=50)
