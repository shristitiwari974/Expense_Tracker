"""Monthly budgets: one overall budget per currency, plus optional per-expense-category budgets."""

from pymongo import ASCENDING, IndexModel
from pymongo.database import Database

from app.core.money import MAX_MINOR
from app.migrations.runner import ensure_collection

VERSION = 4
DESCRIPTION = "Monthly budgets (overall and per expense category) with a unique (user, category, currency) index"

_STR = {"bsonType": "string"}
_DATE = {"bsonType": "date"}


def up(db: Database) -> None:
    ensure_collection(db, "budgets", {"$jsonSchema": {
        "bsonType": "object",
        "required": ["_id", "user_id", "category_id", "currency", "amount_minor", "created_at", "updated_at",
                     "version"],
        "properties": {
            "_id": _STR, "user_id": _STR,
            "category_id": {"bsonType": ["string", "null"]},  # null = the overall monthly budget
            "currency": {"bsonType": "string", "pattern": "^[A-Z]{3}$"},
            "amount_minor": {"bsonType": ["int", "long"], "minimum": 1, "maximum": MAX_MINOR},
            "created_at": _DATE, "updated_at": _DATE,
            "version": {"bsonType": ["int", "long"], "minimum": 1},
        },
    }})
    db.budgets.create_indexes([
        IndexModel([("user_id", ASCENDING), ("category_id", ASCENDING), ("currency", ASCENDING)],
                   name="user_category_currency_unique", unique=True),
    ])
