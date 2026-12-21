"""Ledger HTTP API: transactions, transfers, refunds, categories, payment methods, recurring rules."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Header, Query, Response, status

from app.core.api import Auth, ClientIP
from app.core.errors import ValidationFailed
from app.core.money import MoneyError, from_minor, to_minor, validate_currency
from app.core.util import (
    local_date,
    local_day_end_exclusive_utc,
    local_day_start_utc,
    name_key,
    to_utc_ms,
    utcnow,
)
from app.db import get_db
from app.ledger import categories, duplicates, hooks, payment_methods, recurring, search, summary  # noqa: F401
from app.ledger import transactions as ledger
from app.ledger.audit import history
from app.ledger.schemas import (
    NULLABLE_TXN_FIELDS,
    AuditOut,
    CategoryCreate,
    CategoryOut,
    CategoryPatch,
    DuplicateOut,
    PaymentMethodCreate,
    PaymentMethodOut,
    PaymentMethodPatch,
    RecordOccurrenceOut,
    RecurringCreate,
    RecurringOut,
    RecurringPatch,
    Ref,
    RefundCreate,
    SummaryOut,
    TransactionCreate,
    TransactionDetailOut,
    TransactionOut,
    TransactionPage,
    TransactionPatch,
    TransactionWriteOut,
    TransferCreate,
    TransferPatch,
)

IdempotencyKey = Annotated[str, Header(alias="Idempotency-Key", min_length=8, max_length=100,
                                       pattern=r"^[A-Za-z0-9_\-:.]+$",
                                       description="Client-generated unique key (e.g. a UUID) per logical create")]

tx_router = APIRouter(prefix="/transactions", tags=["transactions"])
transfer_router = APIRouter(prefix="/transfers", tags=["transfers"])
refund_router = APIRouter(prefix="/refunds", tags=["refunds"])
cat_router = APIRouter(prefix="/categories", tags=["categories"])
pm_router = APIRouter(prefix="/payment-methods", tags=["payment-methods"])
rec_router = APIRouter(prefix="/recurring", tags=["recurring"])
routers = [tx_router, transfer_router, refund_router, cat_router, pm_router, rec_router]


# ---------------------------------------------------------------- serialization (batched lookups, no N+1)

class _Refs:
    def __init__(self, user_id: str, docs: list[dict[str, Any]]):
        db = get_db()
        cat_ids = {d["category_id"] for d in docs if d.get("category_id")}
        acc_ids = {d[k] for d in docs for k in ("account_id", "counter_account_id") if d.get(k)}
        pm_ids = {d["payment_method_id"] for d in docs if d.get("payment_method_id")}
        self.cats = categories.names_by_id(user_id, cat_ids)
        self.accs = {a["_id"]: a for a in db.financial_accounts.find(
            {"_id": {"$in": list(acc_ids)}, "user_id": user_id}, {"name": 1, "type": 1, "is_active": 1})} if acc_ids else {}
        self.pms = {p["_id"]: p for p in db.payment_methods.find(
            {"_id": {"$in": list(pm_ids)}, "user_id": user_id}, {"name": 1, "kind": 1, "is_active": 1})} if pm_ids else {}

    def cat(self, cid: str | None) -> Ref | None:
        c = self.cats.get(cid) if cid else None
        return Ref(id=cid, name=c["name"], kind=c["kind"], icon=c.get("icon"), color=c.get("color"),
                   is_archived=c.get("is_archived")) if c and cid else None

    def acc(self, aid: str | None) -> Ref | None:
        a = self.accs.get(aid) if aid else None
        return Ref(id=aid, name=a["name"], kind=a["type"], is_active=a["is_active"]) if a and aid else None

    def pm(self, pid: str | None) -> Ref | None:
        p = self.pms.get(pid) if pid else None
        return Ref(id=pid, name=p["name"], kind=p["kind"], is_active=p["is_active"]) if p and pid else None


_TYPE_LABEL = {"expense": "Expense", "income": "Income", "refund": "Refund", "transfer": "Transfer"}


def txn_out(d: dict[str, Any], refs: _Refs, tz: str) -> TransactionOut:
    cat = refs.cat(d.get("category_id"))
    acc, counter = refs.acc(d.get("account_id")), refs.acc(d.get("counter_account_id"))
    if d.get("title"):
        display = d["title"]
    elif d.get("merchant"):
        display = d["merchant"]
    elif d["type"] == "transfer" and acc and counter:
        display = f"{acc.name} → {counter.name}"
    elif cat:
        display = cat.name
    else:
        display = _TYPE_LABEL[d["type"]]
    return TransactionOut(
        id=d["_id"], type=d["type"], amount_minor=d["amount_minor"], amount=from_minor(d["amount_minor"], d["currency"]),
        currency=d["currency"], title=d.get("title"), display_title=display, category=cat,
        merchant=d.get("merchant"), description=d.get("description"), occurred_at=d["occurred_at"],
        occurred_on_local=local_date(d["occurred_at"], tz), payment_method=refs.pm(d.get("payment_method_id")),
        account=acc, counter_account=counter, refund_of_id=d.get("refund_of_id"),
        refunded_minor=d.get("refunded_minor", 0),
        refundable_minor=(d["amount_minor"] - d.get("refunded_minor", 0)) if d["type"] == "expense" else 0,
        notes=d.get("notes"), tags=d.get("tags") or [], attachment_ref=d.get("attachment_ref"), source=d["source"],
        status=d["status"], recurring_id=d.get("recurring_id"), is_deleted=d["is_deleted"],
        created_at=d["created_at"], updated_at=d["updated_at"], version=d["version"])


def _tz(auth: Any) -> str:
    return auth.user["preferences"]["timezone"]


def _outs(auth: Any, docs: list[dict[str, Any]]) -> list[TransactionOut]:
    refs = _Refs(auth.user_id, docs)
    return [txn_out(d, refs, _tz(auth)) for d in docs]


def _dups(auth: Any, found: list[dict[str, Any]]) -> list[DuplicateOut]:
    outs = _outs(auth, [f["transaction"] for f in found])
    return [DuplicateOut(transaction=o, reasons=f["reasons"], strength=f["strength"]) for o, f in zip(outs, found, strict=True)]


def _minor(amount: str, currency: str, field: str = "amount") -> int:
    try:
        return to_minor(amount, currency)
    except MoneyError as e:
        raise ValidationFailed(str(e), details={field: [str(e)]}) from e


def _write_out(auth: Any, doc: dict[str, Any], replayed: bool) -> TransactionWriteOut:
    dups = [] if doc["is_deleted"] else duplicates.find(auth.user_id, doc, exclude_id=doc["_id"])
    return TransactionWriteOut(transaction=_outs(auth, [doc])[0], idempotent_replay=replayed,
                               possible_duplicates=_dups(auth, dups))


def _create(auth: Any, data: dict[str, Any], key: str, response: Response) -> TransactionWriteOut:
    # Fingerprint the request as sent (before server defaults such as "now"), so a retry of the same
    # request always matches its original even when occurred_at was omitted.
    fp = ledger.fingerprint({k: v for k, v in data.items()})
    data["occurred_at"] = to_utc_ms(data["occurred_at"]) if data.get("occurred_at") else utcnow()
    doc, replayed = ledger.create(auth.user_id, data, idempotency_key=key, actor=ledger.user_actor(auth), fp=fp)
    response.status_code = status.HTTP_200_OK if replayed else status.HTTP_201_CREATED
    if replayed:
        response.headers["Idempotent-Replayed"] = "true"
    return _write_out(auth, doc, replayed)


def _prepare_create(auth: Any, body: Any) -> dict[str, Any]:
    data = body.model_dump(exclude_none=True)
    currency = data.pop("currency", None) or auth.user["preferences"]["currency"]
    data["currency"] = currency
    data["amount_minor"] = _minor(data.pop("amount"), currency)
    return data


def _prepare_patch(existing: dict[str, Any], body: Any, renames: dict[str, str] | None = None) -> tuple[dict[str, Any], int]:
    raw = body.model_dump(exclude_unset=True)
    version = raw.pop("version")
    for src, dst in (renames or {}).items():
        if src in raw:
            raw[dst] = raw.pop(src)
    patch: dict[str, Any] = {}
    for k, v in raw.items():
        if v is None and k not in NULLABLE_TXN_FIELDS:
            continue
        patch[k] = v
    currency = patch.get("currency", existing["currency"])
    if "amount" in patch:
        patch["amount_minor"] = _minor(patch.pop("amount"), currency)
    elif "currency" in patch and patch["currency"] != existing["currency"]:
        # Re-validate the stored amount against the new currency's precision.
        _minor(from_minor(existing["amount_minor"], existing["currency"]), currency)
    if patch.get("occurred_at"):
        patch["occurred_at"] = to_utc_ms(patch["occurred_at"])
    if "tags" in patch and patch["tags"] is None:
        patch["tags"] = []
    return patch, version


# ---------------------------------------------------------------- transactions

@tx_router.post("", status_code=status.HTTP_201_CREATED, response_model=TransactionWriteOut,
                summary="Create an expense, income, refund or transfer (idempotent)")
def create_transaction(body: TransactionCreate, key: IdempotencyKey, auth: Auth, response: Response
                       ) -> TransactionWriteOut:
    return _create(auth, _prepare_create(auth, body), key, response)


@tx_router.post("/duplicate-check", response_model=list[DuplicateOut],
                summary="Preview possible duplicates before saving (nothing is written)")
def duplicate_check(body: TransactionCreate, auth: Auth) -> list[DuplicateOut]:
    data = _prepare_create(auth, body)
    data["occurred_at"] = to_utc_ms(data["occurred_at"]) if data.get("occurred_at") else utcnow()
    return _dups(auth, duplicates.find(auth.user_id, data))


def _date_bounds(auth: Any, date_from: date | None, date_to: date | None) -> tuple[Any, Any]:
    tz = _tz(auth)
    if date_from and date_to and date_to < date_from:
        raise ValidationFailed(details={"date_to": ["Must be on or after date_from."]})
    return (local_day_start_utc(date_from, tz) if date_from else None,
            local_day_end_exclusive_utc(date_to, tz) if date_to else None)


@tx_router.get("", response_model=TransactionPage, summary="Search, filter, sort and page through transactions")
def list_transactions(
    auth: Auth,
    q: Annotated[str | None, Query(max_length=100)] = None,
    type: Annotated[list[str] | None, Query(max_length=4)] = None,  # noqa: A002
    category_id: Annotated[list[str] | None, Query(max_length=50)] = None,
    account_id: Annotated[list[str] | None, Query(max_length=50)] = None,
    payment_method_id: Annotated[list[str] | None, Query(max_length=50)] = None,
    currency: Annotated[str | None, Query(max_length=3)] = None,
    status_: Annotated[list[str] | None, Query(alias="status", max_length=2)] = None,
    merchant: Annotated[str | None, Query(max_length=120)] = None,
    tag: Annotated[str | None, Query(max_length=30)] = None,
    date_from: date | None = None,
    date_to: date | None = None,
    min_amount: Annotated[str | None, Query(max_length=24)] = None,
    max_amount: Annotated[str | None, Query(max_length=24)] = None,
    sort: str = "date_desc",
    limit: Annotated[int, Query(ge=1, le=100)] = 30,
    cursor: Annotated[str | None, Query(max_length=500)] = None,
) -> TransactionPage:
    allowed_types = {"expense", "income", "refund", "transfer"}
    if type and not set(type) <= allowed_types:
        raise ValidationFailed(details={"type": [f"Must be among {sorted(allowed_types)}."]})
    if status_ and not set(status_) <= {"completed", "pending"}:
        raise ValidationFailed(details={"status": ["Must be completed or pending."]})
    cur = None
    if currency:
        try:
            cur = validate_currency(currency)
        except MoneyError as e:
            raise ValidationFailed(details={"currency": [str(e)]}) from e
    amount_currency = cur or auth.user["preferences"]["currency"]
    start, end = _date_bounds(auth, date_from, date_to)
    f = {"types": type, "category_ids": category_id, "account_ids": account_id, "payment_method_ids": payment_method_id,
         "currency": cur, "statuses": status_, "merchant_key": name_key(merchant) if merchant else None, "tag": tag,
         "from_utc": start, "to_utc": end, "q": q.strip() if q and q.strip() else None,
         "min_minor": _minor(min_amount, amount_currency, "min_amount") if min_amount else None,
         "max_minor": _minor(max_amount, amount_currency, "max_amount") if max_amount else None}
    rows, nxt = search.search(auth.user_id, f, sort, limit, cursor)
    return TransactionPage(items=_outs(auth, rows), next_cursor=nxt)


@tx_router.get("/summary", response_model=SummaryOut, summary="Deterministic totals for a period (one currency)")
def get_summary(auth: Auth, date_from: date | None = None, date_to: date | None = None,
                currency: Annotated[str | None, Query(max_length=3)] = None) -> SummaryOut:
    try:
        cur = validate_currency(currency) if currency else auth.user["preferences"]["currency"]
    except MoneyError as e:
        raise ValidationFailed(details={"currency": [str(e)]}) from e
    start, end = _date_bounds(auth, date_from, date_to)
    return SummaryOut(date_from=date_from, date_to=date_to, **summary.totals(auth.user_id, cur, start, end))


@tx_router.get("/{txn_id}", response_model=TransactionDetailOut)
def get_transaction(txn_id: str, auth: Auth) -> TransactionDetailOut:
    doc = ledger.get_owned(auth.user_id, txn_id)
    original = None
    if doc["type"] == "refund" and doc.get("refund_of_id"):
        original = get_db().transactions.find_one({"_id": doc["refund_of_id"], "user_id": auth.user_id})
    refunds = ledger.linked_refunds(auth.user_id, txn_id) if doc["type"] == "expense" else []
    outs = _outs(auth, [doc, *([original] if original else []), *refunds])
    return TransactionDetailOut(
        transaction=outs[0], original_expense=outs[1] if original else None,
        linked_refunds=outs[2:] if original else outs[1:],
        possible_duplicates=_dups(auth, duplicates.find(auth.user_id, doc, exclude_id=txn_id)))


@tx_router.patch("/{txn_id}", response_model=TransactionOut)
def patch_transaction(txn_id: str, body: TransactionPatch, auth: Auth) -> TransactionOut:
    existing = ledger.get_owned(auth.user_id, txn_id)
    patch, version = _prepare_patch(existing, body)
    return _outs(auth, [ledger.update(auth, txn_id, patch, version)])[0]


@tx_router.delete("/{txn_id}", response_model=TransactionOut,
                  summary="Delete (requires confirm=true and the current version)")
def delete_transaction(txn_id: str, auth: Auth, version: Annotated[int, Query(ge=1)],
                       confirm: bool = False, with_refunds: bool = False) -> TransactionOut:
    if not confirm:
        raise ValidationFailed("Deletion must be confirmed.", details={"confirm": ["Must be true."]})
    return _outs(auth, [ledger.delete(auth, txn_id, version, with_refunds=with_refunds)])[0]


@tx_router.get("/{txn_id}/audit", response_model=list[AuditOut])
def get_audit(txn_id: str, auth: Auth) -> list[AuditOut]:
    ledger.get_owned(auth.user_id, txn_id, include_deleted=True)  # ownership check (404 otherwise)
    return [AuditOut(seq=a["seq"], event_type=a["event_type"], changed_fields=a.get("changed_fields", []),
                     changes=a.get("changes", {}), actor_type=a["actor"]["type"],
                     related_transaction_id=a.get("related_transaction_id"), created_at=a["created_at"])
            for a in history(auth.user_id, txn_id)]


@tx_router.get("/{txn_id}/refunds", response_model=list[TransactionOut])
def get_refunds(txn_id: str, auth: Auth) -> list[TransactionOut]:
    ledger.get_owned(auth.user_id, txn_id)
    return _outs(auth, ledger.linked_refunds(auth.user_id, txn_id))


# ---------------------------------------------------------------- transfers

def _owned_of_type(auth: Any, txn_id: str, t: str) -> dict[str, Any]:
    doc = ledger.get_owned(auth.user_id, txn_id)
    if doc["type"] != t:
        from app.core.errors import NotFound

        raise NotFound(f"{t.capitalize()} not found.")
    return doc


@transfer_router.post("", status_code=status.HTTP_201_CREATED, response_model=TransactionWriteOut)
def create_transfer(body: TransferCreate, key: IdempotencyKey, auth: Auth, response: Response) -> TransactionWriteOut:
    data = body.model_dump(exclude_none=True)
    data["account_id"] = data.pop("from_account_id")
    data["counter_account_id"] = data.pop("to_account_id")
    data["type"] = "transfer"
    if not data.get("currency"):
        from app.accounts.service import get_owned as get_account

        data["currency"] = get_account(auth.user_id, data["account_id"])["currency"]
    data["amount_minor"] = _minor(data.pop("amount"), data["currency"])
    return _create(auth, data, key, response)


@transfer_router.get("/{txn_id}", response_model=TransactionOut)
def get_transfer(txn_id: str, auth: Auth) -> TransactionOut:
    return _outs(auth, [_owned_of_type(auth, txn_id, "transfer")])[0]


@transfer_router.patch("/{txn_id}", response_model=TransactionOut)
def patch_transfer(txn_id: str, body: TransferPatch, auth: Auth) -> TransactionOut:
    existing = _owned_of_type(auth, txn_id, "transfer")
    patch, version = _prepare_patch(existing, body, {"from_account_id": "account_id", "to_account_id": "counter_account_id"})
    return _outs(auth, [ledger.update(auth, txn_id, patch, version)])[0]


@transfer_router.delete("/{txn_id}", response_model=TransactionOut)
def delete_transfer(txn_id: str, auth: Auth, version: Annotated[int, Query(ge=1)], confirm: bool = False
                    ) -> TransactionOut:
    _owned_of_type(auth, txn_id, "transfer")
    return delete_transaction(txn_id, auth, version, confirm)


# ---------------------------------------------------------------- refunds

@refund_router.post("", status_code=status.HTTP_201_CREATED, response_model=TransactionWriteOut)
def create_refund(body: RefundCreate, key: IdempotencyKey, auth: Auth, response: Response) -> TransactionWriteOut:
    data = body.model_dump(exclude_none=True)
    data["type"] = "refund"
    if not data.get("currency"):
        if data.get("refund_of_id"):
            data["currency"] = ledger.get_owned(auth.user_id, data["refund_of_id"])["currency"]
        else:
            data["currency"] = auth.user["preferences"]["currency"]
    data["amount_minor"] = _minor(data.pop("amount"), data["currency"])
    return _create(auth, data, key, response)


@refund_router.get("/{txn_id}", response_model=TransactionDetailOut)
def get_refund(txn_id: str, auth: Auth) -> TransactionDetailOut:
    _owned_of_type(auth, txn_id, "refund")
    return get_transaction(txn_id, auth)


@refund_router.patch("/{txn_id}", response_model=TransactionOut)
def patch_refund(txn_id: str, body: TransactionPatch, auth: Auth) -> TransactionOut:
    existing = _owned_of_type(auth, txn_id, "refund")
    if body.type is not None:
        raise ValidationFailed(details={"type": ["A refund's type can't be changed."]})
    patch, version = _prepare_patch(existing, body)
    return _outs(auth, [ledger.update(auth, txn_id, patch, version)])[0]


@refund_router.delete("/{txn_id}", response_model=TransactionOut)
def delete_refund(txn_id: str, auth: Auth, version: Annotated[int, Query(ge=1)], confirm: bool = False
                  ) -> TransactionOut:
    _owned_of_type(auth, txn_id, "refund")
    return delete_transaction(txn_id, auth, version, confirm)


# ---------------------------------------------------------------- categories

def cat_out(d: dict[str, Any]) -> CategoryOut:
    return CategoryOut(id=d["_id"], kind=d["kind"], name=d["name"], icon=d.get("icon"), color=d.get("color"),
                       sort_order=d.get("sort_order", 0), is_system=d["is_system"], is_archived=d["is_archived"],
                       version=d["version"])


@cat_router.get("", response_model=list[CategoryOut])
def list_categories(auth: Auth, kind: str | None = Query(default=None, pattern="^(expense|income)$"),
                    include_archived: bool = False) -> list[CategoryOut]:
    return [cat_out(d) for d in categories.list_categories(auth.user_id, kind, include_archived)]


@cat_router.post("", status_code=status.HTTP_201_CREATED, response_model=CategoryOut)
def create_category(body: CategoryCreate, auth: Auth, ip: ClientIP) -> CategoryOut:
    return cat_out(categories.create(auth, body.model_dump(exclude_none=True), ip))


@cat_router.get("/{category_id}", response_model=CategoryOut)
def get_category(category_id: str, auth: Auth) -> CategoryOut:
    return cat_out(categories.get_visible(auth.user_id, category_id))


@cat_router.patch("/{category_id}", response_model=CategoryOut)
def patch_category(category_id: str, body: CategoryPatch, auth: Auth, ip: ClientIP) -> CategoryOut:
    data = {k: v for k, v in body.model_dump(exclude_unset=True).items()
            if not (v is None and k in ("name", "sort_order", "version"))}
    return cat_out(categories.update(auth, category_id, data, ip))


@cat_router.post("/{category_id}/archive", response_model=CategoryOut)
def archive_category(category_id: str, auth: Auth, ip: ClientIP) -> CategoryOut:
    return cat_out(categories.set_archived(auth, category_id, True, ip))


@cat_router.post("/{category_id}/restore", response_model=CategoryOut)
def restore_category(category_id: str, auth: Auth, ip: ClientIP) -> CategoryOut:
    return cat_out(categories.set_archived(auth, category_id, False, ip))


# ---------------------------------------------------------------- payment methods

def pm_out(d: dict[str, Any]) -> PaymentMethodOut:
    return PaymentMethodOut(id=d["_id"], name=d["name"], kind=d["kind"], account_id=d.get("account_id"),
                            is_active=d["is_active"], version=d["version"])


@pm_router.get("", response_model=list[PaymentMethodOut])
def list_pms(auth: Auth, include_inactive: bool = True) -> list[PaymentMethodOut]:
    return [pm_out(d) for d in payment_methods.list_methods(auth.user_id, include_inactive)]


@pm_router.post("", status_code=status.HTTP_201_CREATED, response_model=PaymentMethodOut)
def create_pm(body: PaymentMethodCreate, auth: Auth, ip: ClientIP) -> PaymentMethodOut:
    return pm_out(payment_methods.create(auth, body.model_dump(exclude_none=True), ip))


@pm_router.patch("/{pm_id}", response_model=PaymentMethodOut)
def patch_pm(pm_id: str, body: PaymentMethodPatch, auth: Auth, ip: ClientIP) -> PaymentMethodOut:
    data = {k: v for k, v in body.model_dump(exclude_unset=True).items() if not (v is None and k in ("name", "kind", "version"))}
    return pm_out(payment_methods.update(auth, pm_id, data, ip))


@pm_router.post("/{pm_id}/deactivate", response_model=PaymentMethodOut)
def deactivate_pm(pm_id: str, auth: Auth, ip: ClientIP) -> PaymentMethodOut:
    return pm_out(payment_methods.set_active(auth, pm_id, False, ip))


@pm_router.post("/{pm_id}/reactivate", response_model=PaymentMethodOut)
def reactivate_pm(pm_id: str, auth: Auth, ip: ClientIP) -> PaymentMethodOut:
    return pm_out(payment_methods.set_active(auth, pm_id, True, ip))


# ---------------------------------------------------------------- recurring

def rec_out(auth: Any, d: dict[str, Any]) -> RecurringOut:
    refs = _Refs(auth.user_id, [d])
    from datetime import datetime
    from zoneinfo import ZoneInfo

    today = datetime.now(ZoneInfo(_tz(auth))).date()
    nxt = date.fromisoformat(d["next_occurrence_date"]) if d.get("next_occurrence_date") else None
    return RecurringOut(
        id=d["_id"], type=d["type"], amount_minor=d["amount_minor"], amount=from_minor(d["amount_minor"], d["currency"]),
        currency=d["currency"], title=d.get("title"), category=refs.cat(d.get("category_id")),
        merchant=d.get("merchant"), account=refs.acc(d.get("account_id")), payment_method=refs.pm(d.get("payment_method_id")),
        notes=d.get("notes"), tags=d.get("tags") or [], frequency=d["frequency"], interval=d["interval"],
        start_date=date.fromisoformat(d["start_date"]),
        end_date=date.fromisoformat(d["end_date"]) if d.get("end_date") else None, next_occurrence_date=nxt,
        is_due=bool(d["is_active"] and nxt and nxt <= today),
        last_posted_date=date.fromisoformat(d["last_posted_date"]) if d.get("last_posted_date") else None,
        is_active=d["is_active"], version=d["version"])


def _rec_data(auth: Any, raw: dict[str, Any], existing: dict[str, Any] | None = None) -> dict[str, Any]:
    for k in ("start_date", "end_date"):
        if isinstance(raw.get(k), date):
            raw[k] = raw[k].isoformat()
    if "currency" in raw or "amount" in raw:
        cur = raw.get("currency") or (existing["currency"] if existing else auth.user["preferences"]["currency"])
        raw["currency"] = cur
        amount = raw.pop("amount", None) or from_minor(existing["amount_minor"], existing["currency"])  # type: ignore[index]
        raw["amount_minor"] = _minor(amount, cur)
    return raw


@rec_router.get("", response_model=list[RecurringOut])
def list_recurring(auth: Auth) -> list[RecurringOut]:
    return [rec_out(auth, d) for d in recurring.list_rules(auth.user_id)]


@rec_router.post("", status_code=status.HTTP_201_CREATED, response_model=RecurringOut)
def create_recurring(body: RecurringCreate, key: IdempotencyKey, auth: Auth, ip: ClientIP, response: Response
                     ) -> RecurringOut:
    raw = body.model_dump(exclude_none=True)
    raw.setdefault("currency", auth.user["preferences"]["currency"])
    data = _rec_data(auth, raw)
    doc, replayed = recurring.create(auth, data, key, ledger.fingerprint(data), ip)
    if replayed:
        response.status_code = status.HTTP_200_OK
        response.headers["Idempotent-Replayed"] = "true"
    return rec_out(auth, doc)


@rec_router.get("/{rule_id}", response_model=RecurringOut)
def get_recurring(rule_id: str, auth: Auth) -> RecurringOut:
    return rec_out(auth, recurring.get_owned(auth.user_id, rule_id))


@rec_router.patch("/{rule_id}", response_model=RecurringOut)
def patch_recurring(rule_id: str, body: RecurringPatch, auth: Auth, ip: ClientIP) -> RecurringOut:
    existing = recurring.get_owned(auth.user_id, rule_id)
    raw = body.model_dump(exclude_unset=True)
    version = raw.pop("version")
    raw = {k: v for k, v in raw.items()
           if not (v is None and k in ("amount", "currency", "title", "frequency", "interval", "start_date", "tags"))}
    data = _rec_data(auth, raw, existing)
    return rec_out(auth, recurring.update(auth, rule_id, data, version, ip))


@rec_router.post("/{rule_id}/activate", response_model=RecurringOut)
def activate_recurring(rule_id: str, auth: Auth, ip: ClientIP) -> RecurringOut:
    return rec_out(auth, recurring.set_active(auth, rule_id, True, ip))


@rec_router.post("/{rule_id}/deactivate", response_model=RecurringOut)
def deactivate_recurring(rule_id: str, auth: Auth, ip: ClientIP) -> RecurringOut:
    return rec_out(auth, recurring.set_active(auth, rule_id, False, ip))


@rec_router.post("/{rule_id}/record", response_model=RecordOccurrenceOut,
                 summary="Record the next DUE occurrence in the ledger (idempotent)")
def record_occurrence(rule_id: str, auth: Auth) -> RecordOccurrenceOut:
    doc, rule = recurring.post_occurrence(auth.user_id, rule_id, ledger.user_actor(auth))
    return RecordOccurrenceOut(transaction=_outs(auth, [doc])[0], recurring=rec_out(auth, rule))


@rec_router.post("/{rule_id}/skip", response_model=RecurringOut, summary="Skip the next occurrence")
def skip_occurrence(rule_id: str, auth: Auth, ip: ClientIP) -> RecurringOut:
    return rec_out(auth, recurring.skip_next(auth, rule_id, ip))


_ = timedelta  # keep import for type checkers
