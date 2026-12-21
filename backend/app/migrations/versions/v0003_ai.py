"""AI assistant: short conversation history, chat-turn idempotency records, pending confirmations."""

from pymongo import ASCENDING, DESCENDING, IndexModel
from pymongo.database import Database

from app.migrations.runner import ensure_collection

VERSION = 3
DESCRIPTION = "AI assistant collections (conversations, turns, pending actions) with TTL cleanup"

_STR = {"bsonType": "string"}
_DATE = {"bsonType": "date"}


def up(db: Database) -> None:
    ensure_collection(db, "ai_conversations", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "messages", "created_at", "updated_at"],
        "properties": {"_id": _STR, "user_id": _STR, "messages": {"bsonType": "array"},
                       "created_at": _DATE, "updated_at": _DATE},
    }})
    db.ai_conversations.create_indexes([
        IndexModel([("user_id", ASCENDING), ("updated_at", DESCENDING)], name="user_recent"),
    ])

    # One record per chat request (Idempotency-Key): a retried request gets the stored answer instead
    # of running the model and its tools again. Kept for 2 days.
    ensure_collection(db, "ai_turns", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "conversation_id", "request_hash", "response", "created_at"],
        "properties": {"_id": _STR, "user_id": _STR, "conversation_id": _STR, "request_hash": _STR,
                       "response": {"bsonType": "object"}, "created_at": _DATE},
    }})
    db.ai_turns.create_indexes([
        IndexModel([("created_at", ASCENDING)], name="ttl_2d", expireAfterSeconds=2 * 24 * 3600),
        IndexModel([("user_id", ASCENDING)], name="user"),
    ])

    # Deletions proposed by the assistant wait here until the user taps Confirm (or they expire).
    ensure_collection(db, "ai_pending_actions", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "conversation_id", "kind", "transaction_id", "expected_version",
                     "status", "created_at", "expires_at"],
        "properties": {"_id": _STR, "user_id": _STR, "conversation_id": _STR,
                       "kind": {"enum": ["delete_transaction"]}, "transaction_id": _STR,
                       "expected_version": {"bsonType": ["int", "long"], "minimum": 1},
                       "status": {"enum": ["pending", "executing", "done", "cancelled", "failed"]},
                       "created_at": _DATE, "expires_at": _DATE},
    }})
    db.ai_pending_actions.create_indexes([
        IndexModel([("user_id", ASCENDING), ("status", ASCENDING)], name="user_status"),
        # Rows are removed a day after they expire; expiry itself is enforced in code.
        IndexModel([("expires_at", ASCENDING)], name="ttl_after_expiry", expireAfterSeconds=24 * 3600),
    ])
