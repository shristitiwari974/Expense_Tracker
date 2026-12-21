"""Expense / income categories: system defaults (read-only) + per-user custom categories."""

from __future__ import annotations

from typing import Any

from pymongo import ReturnDocument
from pymongo.client_session import ClientSession
from pymongo.errors import DuplicateKeyError

from app.auth.service import AuthContext
from app.core import audit as security_audit
from app.core.errors import Conflict, Forbidden, NotFound, PreconditionFailed
from app.core.util import name_key, new_id, utcnow
from app.db import get_db

MAX_CUSTOM_CATEGORIES = 200


def visible_filter(user_id: str) -> dict[str, Any]:
    return {"$or": [{"user_id": None}, {"user_id": user_id}]}


def get_visible(user_id: str, category_id: str, session: ClientSession | None = None) -> dict[str, Any]:
    doc = get_db().categories.find_one({"_id": category_id, **visible_filter(user_id)}, session=session)
    if not doc:
        raise NotFound("Category not found.")
    return doc


def require_assignable(user_id: str, category_id: str, txn_type: str, *, allow_archived: bool = False,
                       session: ClientSession | None = None) -> dict[str, Any]:
    """A category can be put on a transaction only if visible to the user and of a compatible kind."""
    cat = get_visible(user_id, category_id, session)
    expected = "income" if txn_type == "income" else "expense"  # refunds reduce expense categories
    if cat["kind"] != expected:
        raise Conflict(f"An {cat['kind']} category can't be used for a {txn_type}.", code="category_kind_mismatch")
    if cat["is_archived"] and not allow_archived:
        raise Conflict("This category is archived. Restore it to use it.", code="category_archived")
    return cat


def list_categories(user_id: str, kind: str | None, include_archived: bool) -> list[dict[str, Any]]:
    q: dict[str, Any] = visible_filter(user_id)
    if kind:
        q["kind"] = kind
    if not include_archived:
        q["is_archived"] = False
    return list(get_db().categories.find(q).sort([("kind", 1), ("is_system", -1), ("sort_order", 1), ("name_key", 1)])
                .limit(MAX_CUSTOM_CATEGORIES + 50))


def create(ctx: AuthContext, data: dict[str, Any], ip: str | None) -> dict[str, Any]:
    db = get_db()
    key = name_key(data["name"])
    if db.categories.find_one({"user_id": None, "kind": data["kind"], "name_key": key}):
        raise Conflict("A default category with this name already exists.", code="duplicate_name")
    if db.categories.count_documents({"user_id": ctx.user_id}) >= MAX_CUSTOM_CATEGORIES:
        raise Conflict(f"You can have at most {MAX_CUSTOM_CATEGORIES} custom categories.", code="limit_reached")
    now = utcnow()
    doc = {"_id": new_id(), "user_id": ctx.user_id, "kind": data["kind"], "name": data["name"], "name_key": key,
           "icon": data.get("icon"), "color": data.get("color"), "sort_order": data.get("sort_order", 100),
           "is_system": False, "is_archived": False, "created_at": now, "updated_at": now, "version": 1}
    try:
        db.categories.insert_one(doc)
    except DuplicateKeyError as exc:
        raise Conflict("You already have a category with this name.", code="duplicate_name") from exc
    security_audit.record("category.created", user_id=ctx.user_id, ip=ip, category_id=doc["_id"], kind=doc["kind"])
    return doc


def _owned_custom(user_id: str, category_id: str) -> dict[str, Any]:
    doc = get_visible(user_id, category_id)
    if doc["is_system"]:
        raise Forbidden("Default categories can't be changed.", code="system_category")
    return doc


def update(ctx: AuthContext, category_id: str, data: dict[str, Any], ip: str | None) -> dict[str, Any]:
    existing = _owned_custom(ctx.user_id, category_id)
    expected_version = data.pop("version", None)
    sets: dict[str, Any] = {**data, "updated_at": utcnow()}
    if "name" in data:
        key = name_key(data["name"])
        if get_db().categories.find_one({"user_id": None, "kind": existing["kind"], "name_key": key}):
            raise Conflict("A default category with this name already exists.", code="duplicate_name")
        sets["name_key"] = key
    q: dict[str, Any] = {"_id": category_id, "user_id": ctx.user_id}
    if expected_version is not None:
        q["version"] = expected_version
    try:
        doc = get_db().categories.find_one_and_update(q, {"$set": sets, "$inc": {"version": 1}},
                                                      return_document=ReturnDocument.AFTER)
    except DuplicateKeyError as exc:
        raise Conflict("You already have a category with this name.", code="duplicate_name") from exc
    if not doc:
        raise PreconditionFailed()
    security_audit.record("category.updated", user_id=ctx.user_id, ip=ip, category_id=category_id,
                          fields=sorted(data))
    return doc


def set_archived(ctx: AuthContext, category_id: str, archived: bool, ip: str | None) -> dict[str, Any]:
    """Archiving hides a category from pickers; existing transactions keep their reference and still
    display it (marked archived). Categories are never hard-deleted while referenced."""
    _owned_custom(ctx.user_id, category_id)
    doc = get_db().categories.find_one_and_update(
        {"_id": category_id, "user_id": ctx.user_id},
        {"$set": {"is_archived": archived, "updated_at": utcnow()}, "$inc": {"version": 1}},
        return_document=ReturnDocument.AFTER)
    security_audit.record("category.archived" if archived else "category.restored", user_id=ctx.user_id, ip=ip,
                          category_id=category_id)
    return doc  # type: ignore[return-value]


def names_by_id(user_id: str, ids: set[str]) -> dict[str, dict[str, Any]]:
    """Batch lookup used by list endpoints (avoids N+1 queries)."""
    if not ids:
        return {}
    cur = get_db().categories.find({"_id": {"$in": list(ids)}, **visible_filter(user_id)},
                                   {"name": 1, "kind": 1, "icon": 1, "color": 1, "is_archived": 1})
    return {d["_id"]: d for d in cur}
