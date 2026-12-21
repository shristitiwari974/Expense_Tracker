"""One bounded agent loop: message -> model -> approved tools -> model -> reply.

  1. receive the user's message            4. the model decides: answer, ask, or call tools
  2. load recent conversation context      5. each tool call is validated and run by tools.execute
  3. add today's date, currency, the       6. results (from the database) go back to the model
     user's categories and accounts        7. repeat, at most `max_rounds` times, then reply

Guarantees that do not depend on the model behaving:
  * the model can only use the five registered tools; arguments are validated before anything runs
  * a deletion is only ever proposed here - it runs from a separate endpoint after the user's tap
  * `actions` in the result are built from what the ledger actually stored
  * if the model fails after something was saved, the reply is written from `actions` instead
"""

from __future__ import annotations

import logging
import re
from dataclasses import dataclass, field
from typing import Any

from app.ai.llm import LLM, LLMUnavailable
from app.ai.tools import TOOL_DEFINITIONS, WRITE_ACTIONS, ToolContext, ToolOutput, execute
from app.core.logging import log_event

SYSTEM_PROMPT = """You are the assistant inside a personal expense tracker app. You help one signed-in user \
record and understand their own money, using only the tools provided.

How to work:
- When the user says they spent money and the amount is clear, call create_expense right away (one call per \
expense). Pick the closest category from the user's list. If the amount is missing or unclear, ask for it - \
never guess an amount.
- Follow-ups like "also add 200 for snacks" or "change that to 350" refer to the conversation so far; use the \
transaction ids shown in earlier results.
- To change or delete something, identify it with transaction_id from an earlier result, or with match \
details. If the tool reports several candidates, ask which one the user means; never pick one yourself.
- delete_transaction only proposes the deletion. Tell the user to tap Delete on the card to confirm. Never say \
anything was deleted.
- For any total, comparison or "biggest expenses" question call get_spending_summary and quote its figures \
exactly. Never add up amounts yourself and never estimate.
- Every new request needs a new tool call in this turn: a "delete"/"remove" request needs a \
delete_transaction call now, even if an earlier result showed that entry. Earlier results are history, not \
actions you just took.
- Report only what tool results say. If a tool returns an error, say plainly that it did not happen and why. \
Never claim something was saved, changed or deleted unless a tool result says so.
- You cannot see bank accounts, give investment advice, or do anything outside this app's ledger. Transfers \
between the user's own accounts are not spending; refunds are not income.

Style: short, friendly, plain text (no markdown tables or headings). Show amounts with the currency symbol, \
e.g. ₹1,250.50 for INR, using Indian digit grouping for INR."""

# Words that claim the app's data changed. A reply containing them is only accepted when this turn has
# a matching action card; otherwise the model is corrected once, then overruled (never a false claim).
_CLAIM_PATTERNS: dict[str, re.Pattern[str]] = {
    "saved": re.compile(r"\b(saved|added|recorded|logged|created)\b", re.I),
    "updated": re.compile(r"\b(updated|changed|edited|modified)\b", re.I),
    "delete": re.compile(r"\b(deleted|removed|proposed|tap (the )?delete|confirm (the )?delet)", re.I),
}
_CLAIM_NEEDS = {"saved": {"transaction_created"}, "updated": {"transaction_updated"},
                "delete": {"confirm_delete"}}

UNSUPPORTED_CLAIM_NUDGE = (
    "System check: your reply describes a change, but you did not call any tool for it in this turn, so "
    "NOTHING has happened yet. Call the right tool now (for example delete_transaction or create_expense), "
    "or tell the user plainly that nothing was changed.")
UNSUPPORTED_CLAIM_REPLY = ("I didn't make that change - nothing was saved, changed or deleted. "
                           "Please ask again, for example \"delete my last expense\".")


def unsupported_claim(reply: str, actions: list[dict[str, Any]]) -> str | None:
    """Return the kind of change the reply claims but no action in this turn backs, else None."""
    have = {a["type"] for a in actions}
    for kind, pat in _CLAIM_PATTERNS.items():
        if pat.search(reply) and not (_CLAIM_NEEDS[kind] & have):
            return kind
    return None


REFUSAL_REPLY = "I can't help with that request. I can add, find, change or remove your transactions, " \
                "and answer questions about your spending."


@dataclass
class TurnResult:
    reply: str
    actions: list[dict[str, Any]]
    degraded: bool = False             # the model failed mid-way; reply built from `actions`
    tool_calls: list[str] = field(default_factory=list)
    stop: str = "end_turn"


def _block_type(b: Any) -> str | None:
    return b.get("type") if isinstance(b, dict) else getattr(b, "type", None)


def _attr(b: Any, name: str) -> Any:
    return b.get(name) if isinstance(b, dict) else getattr(b, name, None)


def summarize_actions(actions: list[dict[str, Any]]) -> str:
    """Plain-text description of what really happened, for when the model can't finish its reply."""
    parts: list[str] = []
    for a in actions:
        t = a.get("type")
        txn = a.get("transaction") or {}
        label = f"{txn.get('display_title', 'entry')} ({txn.get('amount', '')} {txn.get('currency', '')})".strip()
        if t == "transaction_created":
            parts.append(f"Saved: {label}.")
        elif t == "transaction_updated":
            parts.append(f"Updated: {label}.")
        elif t == "confirm_delete":
            parts.append(f"Waiting for you to confirm deleting {label}.")
    return " ".join(parts)


def history_note(actions: list[dict[str, Any]]) -> str | None:
    """Compact record of results, stored with the assistant's reply so follow-ups can refer to them."""
    notes: list[str] = []
    for a in actions:
        t = a.get("type")
        if t in ("transaction_created", "transaction_updated", "confirm_delete"):
            x = a["transaction"]
            notes.append(f"{t}: transaction_id={x['id']} version={x['version']} {x['display_title']} "
                         f"{x['amount']} {x['currency']} on {x['occurred_on_local']}")
        elif t in ("transactions_found", "choose_transaction"):
            for x in a.get("items", [])[:10]:
                notes.append(f"listed: transaction_id={x['id']} version={x['version']} {x['display_title']} "
                             f"{x['amount']} {x['currency']} on {x['occurred_on_local']}")
    return "; ".join(notes) if notes else None


def build_history(stored: list[dict[str, Any]], limit: int) -> list[dict[str, Any]]:
    """Recent messages as plain text turns (no tool blocks), starting with a user turn."""
    msgs: list[dict[str, Any]] = []
    for m in stored[-limit:]:
        role = "assistant" if m.get("role") == "assistant" else "user"
        text = m.get("text") or ""
        if m.get("note"):
            text = f"{text}\n[results: {m['note']}]"
        if text.strip():
            msgs.append({"role": role, "content": text})
    while msgs and msgs[0]["role"] != "user":
        msgs.pop(0)
    return msgs


def context_block(ctx: ToolContext, category_names: list[str], account_names: list[str]) -> str:
    return (f"Today is {ctx.today.isoformat()} ({ctx.today.strftime('%A')}) in the user's timezone {ctx.tz}. "
            f"The user's currency is {ctx.currency}. "
            f"Expense categories: {', '.join(category_names) or '(none)'}. "
            f"Accounts: {', '.join(account_names) or '(none set up)'}.")


def run_turn(*, llm: LLM, ctx: ToolContext, history: list[dict[str, Any]], user_text: str, context: str,
             max_rounds: int) -> TurnResult:
    system = [{"type": "text", "text": SYSTEM_PROMPT}, {"type": "text", "text": context}]
    messages: list[dict[str, Any]] = [*history, {"role": "user", "content": user_text}]
    calls: list[str] = []
    nudged = False

    def degraded_reply() -> TurnResult:
        done = summarize_actions(ctx.actions)
        reply = (done + " " if done else "") + "I couldn't finish my reply, so please check the cards above."
        return TurnResult(reply=reply.strip(), actions=ctx.actions, degraded=True, tool_calls=calls, stop="error")

    for round_no in range(max_rounds):
        try:
            response = llm.respond(system=system, messages=messages, tools=TOOL_DEFINITIONS)
        except LLMUnavailable:
            if any(a["type"] in WRITE_ACTIONS or a["type"] == "confirm_delete" for a in ctx.actions):
                return degraded_reply()
            raise
        stop = _attr(response, "stop_reason")
        content = list(_attr(response, "content") or [])
        texts = [_attr(b, "text") or "" for b in content if _block_type(b) == "text"]
        tool_uses = [b for b in content if _block_type(b) == "tool_use"]
        if stop == "refusal":
            log_event("ai.refusal", round=round_no)
            return TurnResult(reply=REFUSAL_REPLY, actions=ctx.actions, tool_calls=calls, stop="refusal")
        if stop == "max_tokens":
            log_event("ai.max_tokens", level=logging.WARNING, round=round_no)
            return degraded_reply()
        if not tool_uses:
            reply = "\n".join(t.strip() for t in texts if t.strip())
            # Only when no tool ran this turn and it isn't a clarifying question (cheap, low false-positive).
            claim = None if calls or reply.rstrip().endswith("?") else unsupported_claim(reply, ctx.actions)
            if claim and not nudged and round_no + 1 < max_rounds:
                nudged = True
                log_event("ai.unsupported_claim", level=logging.WARNING, claim=claim, retried=True)
                messages.append({"role": "assistant", "content": content})
                messages.append({"role": "user", "content": UNSUPPORTED_CLAIM_NUDGE})
                continue
            if claim:
                log_event("ai.unsupported_claim", level=logging.WARNING, claim=claim, retried=False)
                reply = (summarize_actions(ctx.actions) + " " if ctx.actions else "") + UNSUPPORTED_CLAIM_REPLY
            return TurnResult(reply=reply or summarize_actions(ctx.actions) or "Done.", actions=ctx.actions,
                              tool_calls=calls, stop=stop or "end_turn")
        # Send the assistant turn back unchanged, then all results
        # in ONE user message, in the same order as the calls.
        messages.append({"role": "assistant", "content": content})
        results: list[dict[str, Any]] = []
        for b in tool_uses:
            name = _attr(b, "name") or ""
            calls.append(name)
            out: ToolOutput = execute(ctx, name, _attr(b, "input"))
            block: dict[str, Any] = {"type": "tool_result", "tool_use_id": _attr(b, "id"), "content": out.content}
            if out.is_error:
                block["is_error"] = True
            results.append(block)
        messages.append({"role": "user", "content": results})

    log_event("ai.max_rounds_reached", level=logging.WARNING, rounds=max_rounds, calls=len(calls))
    done = summarize_actions(ctx.actions)
    reply = (done + " " if done else "") + "That needed more steps than I'm allowed in one message. " \
                                           "Please try a simpler request."
    return TurnResult(reply=reply.strip(), actions=ctx.actions, tool_calls=calls, stop="max_rounds")
