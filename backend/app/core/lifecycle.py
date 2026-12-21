"""Cross-module data lifecycle contracts: data export and account deletion.

Every module that stores user data registers a participant with:
  * exporter(user_id) -> iterable of (section_name, iterable_of_json_ready_dicts)
  * deleter(user_id)  -> {"collection": deleted_count, ...}; MUST be idempotent (safe to re-run)
  * order             -> deleters run in ascending order (dependants before what they reference)

Account deletion (see users/service.py) is two-phase so it scales beyond a single MongoDB
transaction's limits:
  1. One transaction marks the user `pending_deletion` and revokes every session (the account is
     unusable from this instant).
  2. Every registered deleter runs, then the user document is removed. If the process dies midway,
     `python -m app.cli resume-deletions` re-runs the idempotent deleters for pending users.
Future modules (memory, attachments, ...) MUST register here; that is the only deletion path.
Resources outside MongoDB (e.g. object storage) must be removed by their deleter or recorded in a
durable cleanup queue by it.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any

Exporter = Callable[[str], Iterable[tuple[str, Iterable[dict[str, Any]]]]]
Deleter = Callable[[str], dict[str, int]]


@dataclass(frozen=True)
class LifecycleParticipant:
    name: str
    exporter: Exporter
    deleter: Deleter
    order: int


_participants: dict[str, LifecycleParticipant] = {}


def register(name: str, *, exporter: Exporter, deleter: Deleter, order: int) -> None:
    _participants[name] = LifecycleParticipant(name, exporter, deleter, order)


def participants() -> list[LifecycleParticipant]:
    return sorted(_participants.values(), key=lambda p: p.order)
