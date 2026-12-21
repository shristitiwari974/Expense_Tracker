"""Module 2: financial ledger - categories, payment methods, transactions, audit, recurring rules."""

from pymongo import ASCENDING, DESCENDING, IndexModel, UpdateOne
from pymongo.database import Database

from app.core.money import MAX_MINOR
from app.migrations.runner import ensure_collection

VERSION = 2
DESCRIPTION = "Module 2 financial ledger collections, validators, indexes and default categories"

_STR = {"bsonType": "string"}
_STR_OR_NULL = {"bsonType": ["string", "null"]}
_DATE = {"bsonType": "date"}
_DATE_OR_NULL = {"bsonType": ["date", "null"]}
_BOOL = {"bsonType": "bool"}
_INT = {"bsonType": ["int", "long"]}
_AMOUNT = {"bsonType": ["int", "long"], "minimum": 1, "maximum": MAX_MINOR}
_CURRENCY = {"bsonType": "string", "pattern": "^[A-Z]{3}$"}

DEFAULT_EXPENSE = [
    ("food-dining", "Food & Dining", "utensils", "#E8590C"),
    ("groceries", "Groceries", "shopping-basket", "#2F9E44"),
    ("shopping", "Shopping", "shopping-bag", "#AE3EC9"),
    ("travel-transport", "Travel & Transport", "car", "#1971C2"),
    ("bills-utilities", "Bills & Utilities", "receipt", "#F08C00"),
    ("entertainment", "Entertainment", "film", "#D6336C"),
    ("healthcare", "Healthcare", "heart-pulse", "#E03131"),
    ("education", "Education", "graduation-cap", "#3B5BDB"),
    ("housing-rent", "Housing & Rent", "home", "#5F3DC4"),
    ("personal-care", "Personal Care", "sparkles", "#C2255C"),
    ("subscriptions", "Subscriptions", "repeat", "#0C8599"),
    ("other", "Other", "circle-dashed", "#868E96"),
]
DEFAULT_INCOME = [
    ("salary", "Salary", "briefcase", "#2B8A3E"),
    ("freelance", "Freelance Income", "laptop", "#1098AD"),
    ("business", "Business Income", "store", "#5C940D"),
    ("investment", "Investment Income", "trending-up", "#0B7285"),
    ("gifts", "Gifts", "gift", "#D9480F"),
    ("other-income", "Other Income", "circle-plus", "#868E96"),
]


def up(db: Database) -> None:
    # ---------------- categories
    ensure_collection(db, "categories", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "kind", "name", "name_key", "is_system", "is_archived", "sort_order",
                     "created_at", "updated_at", "version"],
        "properties": {
            "_id": _STR, "user_id": _STR_OR_NULL, "kind": {"enum": ["expense", "income"]},
            "name": {"bsonType": "string", "minLength": 1, "maxLength": 40}, "name_key": _STR,
            "is_system": _BOOL, "is_archived": _BOOL, "sort_order": _INT,
            "created_at": _DATE, "updated_at": _DATE, "version": _INT,
        },
    }})
    db.categories.create_indexes([
        IndexModel([("user_id", ASCENDING), ("kind", ASCENDING), ("name_key", ASCENDING)], unique=True,
                   name="uq_owner_kind_name"),
        IndexModel([("user_id", ASCENDING), ("kind", ASCENDING), ("is_archived", ASCENDING),
                    ("sort_order", ASCENDING)], name="ix_owner_kind"),
    ])
    from app.core.util import utcnow

    now = utcnow()
    ops = []
    for kind, rows, prefix in (("expense", DEFAULT_EXPENSE, "sys-exp-"), ("income", DEFAULT_INCOME, "sys-inc-")):
        for order, (slug, name, icon, color) in enumerate(rows):
            ops.append(UpdateOne({"_id": prefix + slug}, {"$setOnInsert": {
                "_id": prefix + slug, "user_id": None, "kind": kind, "name": name, "name_key": name.casefold(),
                "icon": icon, "color": color, "is_system": True, "is_archived": False, "sort_order": order,
                "created_at": now, "updated_at": now, "version": 1,
            }}, upsert=True))
    db.categories.bulk_write(ops)

    # ---------------- payment methods
    ensure_collection(db, "payment_methods", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "name", "name_key", "kind", "is_active", "created_at", "updated_at", "version"],
        "properties": {
            "_id": _STR, "user_id": _STR, "name": {"bsonType": "string", "minLength": 1, "maxLength": 40},
            "kind": {"enum": ["cash", "upi", "debit_card", "credit_card", "net_banking", "wallet", "cheque",
                              "bank_transfer", "other"]},
            "account_id": _STR_OR_NULL, "is_active": _BOOL, "version": _INT,
        },
    }})
    db.payment_methods.create_indexes([
        IndexModel([("user_id", ASCENDING), ("name_key", ASCENDING)], unique=True, name="uq_user_name"),
        IndexModel([("user_id", ASCENDING), ("is_active", ASCENDING)], name="ix_user_active"),
    ])

    # ---------------- transactions (the ledger)
    ensure_collection(db, "transactions", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "type", "amount_minor", "currency", "occurred_at", "status", "source",
                     "is_deleted", "refunded_minor", "tags", "created_at", "updated_at", "version"],
        "properties": {
            "_id": _STR, "user_id": _STR,
            "type": {"enum": ["expense", "income", "refund", "transfer"]},
            "amount_minor": _AMOUNT, "currency": _CURRENCY,
            "refunded_minor": {"bsonType": ["int", "long"], "minimum": 0, "maximum": MAX_MINOR},
            "status": {"enum": ["completed", "pending"]},
            "source": {"enum": ["manual", "offline_draft", "recurring", "import", "ai_agent", "invoice"]},
            "occurred_at": _DATE, "is_deleted": _BOOL, "deleted_at": _DATE_OR_NULL,
            "category_id": _STR_OR_NULL, "account_id": _STR_OR_NULL, "counter_account_id": _STR_OR_NULL,
            "payment_method_id": _STR_OR_NULL, "refund_of_id": _STR_OR_NULL,
            "tags": {"bsonType": "array", "maxItems": 20, "items": {"bsonType": "string", "maxLength": 30}},
            "version": _INT,
        },
    },
        # Structural invariants enforced by the database itself, not only by the service layer.
        "$and": [
            # amount refunded can never exceed the amount of the expense
            {"$expr": {"$lte": ["$refunded_minor", "$amount_minor"]}},
            # only expenses carry refunds
            {"$or": [{"type": "expense"}, {"refunded_minor": 0}]},
            # transfers: two distinct accounts, no category / refund link
            {"$or": [
                {"type": {"$ne": "transfer"}},
                {"$and": [{"account_id": {"$type": "string"}}, {"counter_account_id": {"$type": "string"}},
                          {"$expr": {"$ne": ["$account_id", "$counter_account_id"]}},
                          {"category_id": None}, {"refund_of_id": None}]},
            ]},
            # non-transfers never have a counter account
            {"$or": [{"type": "transfer"}, {"counter_account_id": None}]},
            # only refunds may link to an original expense
            {"$or": [{"type": "refund"}, {"refund_of_id": None}]},
        ],
    })
    active = {"is_deleted": False}
    db.transactions.create_indexes([
        IndexModel([("user_id", ASCENDING), ("is_deleted", ASCENDING), ("occurred_at", DESCENDING),
                    ("_id", DESCENDING)], name="ix_user_date"),
        IndexModel([("user_id", ASCENDING), ("is_deleted", ASCENDING), ("amount_minor", DESCENDING),
                    ("_id", DESCENDING)], name="ix_user_amount"),
        IndexModel([("user_id", ASCENDING), ("category_id", ASCENDING), ("occurred_at", DESCENDING)],
                   name="ix_user_category_date", partialFilterExpression=active),
        IndexModel([("user_id", ASCENDING), ("account_id", ASCENDING), ("occurred_at", DESCENDING)],
                   name="ix_user_account_date"),
        IndexModel([("user_id", ASCENDING), ("counter_account_id", ASCENDING), ("occurred_at", DESCENDING)],
                   name="ix_user_counter_account_date",
                   partialFilterExpression={"counter_account_id": {"$type": "string"}}),
        IndexModel([("user_id", ASCENDING), ("merchant_key", ASCENDING), ("occurred_at", DESCENDING)],
                   name="ix_user_merchant_date", partialFilterExpression={"merchant_key": {"$type": "string"}}),
        IndexModel([("user_id", ASCENDING), ("type", ASCENDING), ("amount_minor", ASCENDING),
                    ("occurred_at", ASCENDING)], name="ix_duplicate_probe", partialFilterExpression=active),
        IndexModel([("refund_of_id", ASCENDING)], name="ix_refund_of",
                   partialFilterExpression={"refund_of_id": {"$type": "string"}}),
        IndexModel([("user_id", ASCENDING), ("idempotency_key", ASCENDING)], unique=True, name="uq_idempotency",
                   partialFilterExpression={"idempotency_key": {"$type": "string"}}),
        IndexModel([("recurring_id", ASCENDING), ("occurrence_date", ASCENDING)], unique=True,
                   name="uq_recurring_occurrence", partialFilterExpression={"recurring_id": {"$type": "string"}}),
        # Rule 5: an invoice can be settled by at most one live completed ledger entry.
        IndexModel([("user_id", ASCENDING), ("invoice_ref", ASCENDING)], unique=True, name="uq_invoice_paid_once",
                   partialFilterExpression={"invoice_ref": {"$type": "string"}, "status": "completed",
                                            "is_deleted": False}),
        IndexModel([("user_id", ASCENDING), ("payment_method_id", ASCENDING), ("occurred_at", DESCENDING)],
                   name="ix_user_pm_date", partialFilterExpression={"payment_method_id": {"$type": "string"}}),
    ])

    # ---------------- transaction audit history (append-only from the application's point of view)
    ensure_collection(db, "transaction_audit", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "transaction_id", "seq", "event_type", "actor", "created_at"],
        "properties": {
            "_id": _STR, "user_id": _STR, "transaction_id": _STR, "seq": _INT, "event_type": _STR,
            "actor": {"bsonType": "object", "required": ["type"]}, "created_at": _DATE,
        },
    }})
    db.transaction_audit.create_indexes([
        IndexModel([("transaction_id", ASCENDING), ("seq", ASCENDING)], unique=True, name="uq_txn_seq"),
        IndexModel([("user_id", ASCENDING), ("created_at", DESCENDING)], name="ix_user_time"),
    ])

    # ---------------- recurring rules (configuration, NOT ledger entries)
    ensure_collection(db, "recurring_rules", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "type", "amount_minor", "currency", "frequency", "interval", "start_date",
                     "next_occurrence_date", "is_active", "created_at", "updated_at", "version"],
        "properties": {
            "_id": _STR, "user_id": _STR, "type": {"enum": ["expense", "income"]}, "amount_minor": _AMOUNT,
            "currency": _CURRENCY, "frequency": {"enum": ["daily", "weekly", "monthly", "yearly"]},
            "interval": {"bsonType": ["int", "long"], "minimum": 1, "maximum": 365},
            "start_date": {"bsonType": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"},
            "end_date": {"bsonType": ["string", "null"]},
            "next_occurrence_date": {"bsonType": ["string", "null"]},
            "is_active": _BOOL, "version": _INT,
        },
    }})
    db.recurring_rules.create_indexes([
        IndexModel([("user_id", ASCENDING), ("is_active", ASCENDING), ("next_occurrence_date", ASCENDING)],
                   name="ix_user_active_next"),
        IndexModel([("is_active", ASCENDING), ("next_occurrence_date", ASCENDING)], name="ix_due"),
        IndexModel([("user_id", ASCENDING), ("idempotency_key", ASCENDING)], unique=True, name="uq_idempotency",
                   partialFilterExpression={"idempotency_key": {"$type": "string"}}),
    ])
