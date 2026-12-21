"""Operator commands.

  python -m app.cli migrate              apply pending migrations
  python -m app.cli post-due-recurring   post due recurring occurrences (scheduler integration point)
  python -m app.cli resume-deletions     finish any account deletions interrupted midway
"""

from __future__ import annotations

import sys

from app.core.logging import configure_logging


def main(argv: list[str]) -> int:
    configure_logging()
    import app.accounts.service  # noqa: F401  (registers lifecycle participants)
    import app.ai.store  # noqa: F401
    import app.budgets.service  # noqa: F401
    import app.ledger.hooks  # noqa: F401
    import app.users.service  # noqa: F401

    cmd = argv[1] if len(argv) > 1 else ""
    if cmd == "migrate":
        from app.migrations.runner import migrate

        print("applied:", migrate() or "nothing (up to date)")
    elif cmd == "post-due-recurring":
        from app.ledger.recurring import post_all_due

        print(post_all_due())
    elif cmd == "resume-deletions":
        from app.users.service import resume_pending_deletions

        print("resumed:", resume_pending_deletions())
    else:
        print(__doc__)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
