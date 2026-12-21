"""Versioned, forward-only schema migrations for MongoDB.

Each module in app/migrations/versions defines VERSION (int), DESCRIPTION and up(db). Applied
versions are recorded in the `_migrations` collection. Migrations must be idempotent (index
creation and `collMod` are), so re-running after a partial failure is safe.

Run:  python -m app.migrations.runner
"""

from __future__ import annotations

import importlib
import pkgutil
from typing import Any

from pymongo.database import Database
from pymongo.errors import CollectionInvalid

from app.core.logging import configure_logging, log_event
from app.core.util import utcnow
from app.db import get_db


def ensure_collection(db: Database, name: str, validator: dict[str, Any] | None = None) -> None:
    """Create the collection (with a $jsonSchema validator) or update the validator in place."""
    opts: dict[str, Any] = {}
    if validator:
        opts = {"validator": validator, "validationLevel": "strict", "validationAction": "error"}
    try:
        db.create_collection(name, **opts)
    except CollectionInvalid:
        if validator:
            db.command("collMod", name, **opts)


def _versions() -> list[Any]:
    from app.migrations import versions

    mods = []
    for info in pkgutil.iter_modules(versions.__path__):
        mods.append(importlib.import_module(f"app.migrations.versions.{info.name}"))
    mods.sort(key=lambda m: m.VERSION)
    seen = set()
    for m in mods:
        if m.VERSION in seen:
            raise RuntimeError(f"duplicate migration version {m.VERSION}")
        seen.add(m.VERSION)
    return mods


def migrate(db: Database | None = None) -> list[int]:
    db = db if db is not None else get_db()
    applied = {d["_id"] for d in db["_migrations"].find({}, {"_id": 1})}
    ran: list[int] = []
    for mod in _versions():
        if mod.VERSION in applied:
            continue
        mod.up(db)
        db["_migrations"].insert_one({"_id": mod.VERSION, "description": mod.DESCRIPTION, "applied_at": utcnow()})
        log_event("migration.applied", version=mod.VERSION, description=mod.DESCRIPTION)
        ran.append(mod.VERSION)
    return ran


if __name__ == "__main__":
    configure_logging()
    done = migrate()
    print(f"Applied migrations: {done or 'none (up to date)'}")
