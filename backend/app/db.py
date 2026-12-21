"""MongoDB connection management and transaction helper.

One MongoClient per process (it is internally pooled). All multi-document writes go
through `run_in_transaction`, which uses snapshot reads + majority writes and lets the
driver retry transient transaction errors. Callbacks must therefore be safe to re-run.
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC
from typing import TypeVar

from bson.codec_options import CodecOptions
from pymongo import MongoClient, ReadPreference
from pymongo.client_session import ClientSession
from pymongo.database import Database
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from app.config import get_settings

T = TypeVar("T")

_client: MongoClient | None = None
_db_name_override: str | None = None

CODEC = CodecOptions(tz_aware=True, tzinfo=UTC)


def get_client() -> MongoClient:
    global _client
    if _client is None:
        settings = get_settings()
        if not settings.mongodb_uri:
            raise RuntimeError("MONGODB_URI is not configured (set it in backend/.env)")
        _client = MongoClient(
            settings.mongodb_uri,
            maxPoolSize=settings.mongodb_max_pool_size,
            retryWrites=True,
            w="majority",
            serverSelectionTimeoutMS=10_000,
            uuidRepresentation="standard",
            appname="expense-tracker-api",
        )
    return _client


def set_db_name_override(name: str | None) -> None:
    """Used by the test suite to point at an isolated database."""
    global _db_name_override
    _db_name_override = name


def get_db() -> Database:
    name = _db_name_override or get_settings().active_db_name
    return get_client().get_database(name, codec_options=CODEC)


def close_client() -> None:
    global _client
    if _client is not None:
        _client.close()
        _client = None


def run_in_transaction[T](fn: Callable[[ClientSession], T]) -> T:
    """Run `fn(session)` inside a multi-document ACID transaction and return its result.

    Domain exceptions raised by `fn` abort the transaction and propagate unchanged.
    """
    client = get_client()
    with client.start_session() as session:
        return session.with_transaction(
            fn,
            read_concern=ReadConcern("snapshot"),
            write_concern=WriteConcern("majority"),
            read_preference=ReadPreference.PRIMARY,
        )
