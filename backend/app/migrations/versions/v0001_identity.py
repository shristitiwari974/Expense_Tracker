"""Module 1: identity, sessions, one-time tokens, rate limits, audit events, financial accounts."""

from pymongo import ASCENDING, DESCENDING, IndexModel
from pymongo.database import Database

from app.migrations.runner import ensure_collection

VERSION = 1
DESCRIPTION = "Module 1 identity and account configuration collections"

_STR = {"bsonType": "string"}
_DATE = {"bsonType": "date"}
_DATE_OR_NULL = {"bsonType": ["date", "null"]}
_BOOL = {"bsonType": "bool"}
_INT = {"bsonType": ["int", "long"]}

ACCOUNT_TYPES = ["cash", "savings_bank", "current_account", "credit_card", "debit_card", "digital_wallet",
                 "upi", "custom"]


def up(db: Database) -> None:
    ensure_collection(db, "users", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "email", "email_normalized", "password_hash", "status", "profile", "preferences",
                     "created_at", "updated_at", "version"],
        "properties": {
            "_id": _STR, "email": _STR, "email_normalized": _STR, "password_hash": _STR,
            "email_verified_at": _DATE_OR_NULL,
            "status": {"enum": ["active", "disabled", "pending_deletion"]},
            "profile": {"bsonType": "object"}, "preferences": {"bsonType": "object"},
            "created_at": _DATE, "updated_at": _DATE, "version": _INT,
        },
    }})
    db.users.create_indexes([IndexModel([("email_normalized", ASCENDING)], unique=True, name="uq_email")])

    ensure_collection(db, "sessions", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "access_hash", "access_expires_at", "refresh_hash", "refresh_expires_at",
                     "absolute_expires_at", "created_at", "purge_at"],
        "properties": {
            "_id": _STR, "user_id": _STR, "access_hash": _STR, "refresh_hash": _STR,
            "access_expires_at": _DATE, "refresh_expires_at": _DATE, "absolute_expires_at": _DATE,
            "revoked_at": _DATE_OR_NULL, "created_at": _DATE, "purge_at": _DATE,
        },
    }})
    db.sessions.create_indexes([
        IndexModel([("access_hash", ASCENDING)], unique=True, name="uq_access_hash"),
        IndexModel([("refresh_hash", ASCENDING)], unique=True, name="uq_refresh_hash"),
        IndexModel([("prev_refresh_hash", ASCENDING)], name="ix_prev_refresh_hash", sparse=True),
        IndexModel([("user_id", ASCENDING), ("revoked_at", ASCENDING), ("created_at", DESCENDING)],
                   name="ix_user_active"),
        IndexModel([("purge_at", ASCENDING)], expireAfterSeconds=0, name="ttl_purge"),
    ])

    ensure_collection(db, "one_time_tokens", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "purpose", "token_hash", "expires_at", "created_at", "purge_at"],
        "properties": {
            "purpose": {"enum": ["verify_email", "reset_password", "confirm_deletion"]},
            "token_hash": _STR, "expires_at": _DATE, "used_at": _DATE_OR_NULL, "purge_at": _DATE,
        },
    }})
    db.one_time_tokens.create_indexes([
        IndexModel([("token_hash", ASCENDING)], unique=True, name="uq_token_hash"),
        IndexModel([("user_id", ASCENDING), ("purpose", ASCENDING)], name="ix_user_purpose"),
        IndexModel([("purge_at", ASCENDING)], expireAfterSeconds=0, name="ttl_purge"),
    ])

    ensure_collection(db, "rate_limits")
    db.rate_limits.create_indexes([IndexModel([("expires_at", ASCENDING)], expireAfterSeconds=0, name="ttl")])

    ensure_collection(db, "audit_events", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "event_type", "created_at"],
        "properties": {"event_type": _STR, "created_at": _DATE},
    }})
    db.audit_events.create_indexes([
        IndexModel([("user_id", ASCENDING), ("created_at", DESCENDING)], name="ix_user_time"),
    ])

    ensure_collection(db, "financial_accounts", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "name", "name_key", "type", "currency", "is_active", "is_default",
                     "created_at", "updated_at", "version"],
        "properties": {
            "_id": _STR, "user_id": _STR, "name": _STR, "name_key": _STR,
            "type": {"enum": ACCOUNT_TYPES},
            "custom_type_label": {"bsonType": ["string", "null"]},
            "currency": {"bsonType": "string", "pattern": "^[A-Z]{3}$"},
            "last4": {"bsonType": ["string", "null"], "pattern": "^[0-9]{4}$"},
            "is_active": _BOOL, "is_default": _BOOL,
            "created_at": _DATE, "updated_at": _DATE, "version": _INT,
        },
    }})
    db.financial_accounts.create_indexes([
        IndexModel([("user_id", ASCENDING), ("name_key", ASCENDING)], unique=True, name="uq_user_name"),
        IndexModel([("user_id", ASCENDING)], unique=True, name="uq_user_default",
                   partialFilterExpression={"is_default": True}),
        IndexModel([("user_id", ASCENDING), ("is_active", ASCENDING), ("sort_order", ASCENDING)],
                   name="ix_user_active"),
    ])
