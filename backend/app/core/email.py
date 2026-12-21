"""Outbound email behind a small interface.

* `SmtpSender`  - real delivery; success is reported only after the SMTP server accepts the message.
* `DevOutboxSender` - development only: writes .eml files to backend/var/outbox. Settings refuse it
  when APP_ENV=production, so production can never report a "sent" email that went nowhere.
* `DisabledSender` - EMAIL_BACKEND=disabled: nothing is sent; callers skip email-only flows.
* Tests install `CapturingSender` via `set_sender`.

Email bodies contain one-time links; they are never logged.
"""

from __future__ import annotations

import smtplib
import ssl
from dataclasses import dataclass, field
from email.message import EmailMessage
from typing import Protocol

from app.config import get_settings
from app.core.logging import log_event
from app.core.util import new_id, utcnow


@dataclass
class OutgoingEmail:
    to: str
    subject: str
    text: str
    kind: str  # verify_email | password_reset | security_notice | account_exists


@dataclass
class DeliveryResult:
    delivered: bool
    provider_message_id: str | None = None
    error: str | None = None


class EmailSender(Protocol):
    def send(self, message: OutgoingEmail) -> DeliveryResult: ...


class DisabledSender:
    def send(self, message: OutgoingEmail) -> DeliveryResult:
        return DeliveryResult(delivered=False, error="email_disabled")


class DevOutboxSender:
    def send(self, message: OutgoingEmail) -> DeliveryResult:
        s = get_settings()
        s.dev_outbox_dir.mkdir(parents=True, exist_ok=True)
        msg_id = new_id()
        em = EmailMessage()
        em["From"] = s.email_from
        em["To"] = message.to
        em["Subject"] = f"[DEV OUTBOX - NOT SENT] {message.subject}"
        em.set_content(message.text)
        path = s.dev_outbox_dir / f"{utcnow().strftime('%Y%m%dT%H%M%S')}_{message.kind}_{msg_id[:8]}.eml"
        path.write_bytes(bytes(em))
        log_event("email.dev_outbox_written", kind=message.kind, file=path.name)
        # Not a real delivery: report delivered=False so callers never claim it was emailed.
        return DeliveryResult(delivered=False, provider_message_id=None, error="dev_outbox")


class SmtpSender:
    def send(self, message: OutgoingEmail) -> DeliveryResult:
        s = get_settings()
        em = EmailMessage()
        em["From"] = s.email_from
        em["To"] = message.to
        em["Subject"] = message.subject
        em.set_content(message.text)
        try:
            with smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=15) as smtp:
                if s.smtp_starttls:
                    smtp.starttls(context=ssl.create_default_context())
                if s.smtp_username:
                    smtp.login(s.smtp_username, s.smtp_password)
                refused = smtp.send_message(em)
            if refused:
                return DeliveryResult(delivered=False, error="recipient_refused")
            return DeliveryResult(delivered=True, provider_message_id=em.get("Message-ID"))
        except (smtplib.SMTPException, OSError) as exc:
            log_event("email.delivery_failed", kind=message.kind, error=type(exc).__name__)
            return DeliveryResult(delivered=False, error=type(exc).__name__)


@dataclass
class CapturingSender:
    sent: list[OutgoingEmail] = field(default_factory=list)

    def send(self, message: OutgoingEmail) -> DeliveryResult:
        self.sent.append(message)
        return DeliveryResult(delivered=True, provider_message_id=new_id())


_sender: EmailSender | None = None


def get_sender() -> EmailSender:
    global _sender
    if _sender is None:
        backend = get_settings().email_backend
        if backend == "smtp":
            _sender = SmtpSender()
        elif backend == "dev_outbox":
            _sender = DevOutboxSender()
        else:
            _sender = DisabledSender()
    return _sender


def set_sender(sender: EmailSender | None) -> None:
    global _sender
    _sender = sender


def send_email(message: OutgoingEmail) -> DeliveryResult:
    result = get_sender().send(message)
    log_event("email.dispatched", kind=message.kind, delivered=result.delivered, error=result.error)
    return result
