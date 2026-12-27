"""Sending the three emails this application sends.

With no mail server configured the message goes to the API log. That is how the code is
read during development, and it proves nothing about who owns the address, so the
interface says which of the two is in force and startup logs a warning.
"""

from __future__ import annotations

import logging
import smtplib
import ssl
from email.message import EmailMessage
from email.utils import formatdate, make_msgid

import certifi

from app import config

__all__ = ["MailError", "delivery", "send"]

log = logging.getLogger("uvicorn.error")


class MailError(Exception):
    """The mail server did not accept the message."""


def delivery() -> str:
    """``email``, or ``console`` when no mail server is configured."""
    return "email" if config.SMTP_HOST else "console"


def _trusted() -> ssl.SSLContext:
    """The system's certificate authorities, plus certifi's.

    Python from python.org on macOS starts with none of its own, and every secure
    connection to a mail server then fails.
    """
    context = ssl.create_default_context()
    context.load_verify_locations(certifi.where())
    return context


def send(to: str, subject: str, body: str) -> None:
    if delivery() == "console":
        log.warning("No mail server is set, so this email was not sent.\nTo: %s\nSubject: %s\n\n%s",
                    to, subject, body)
        return

    sender = config.SMTP_FROM or config.SMTP_USERNAME
    message = EmailMessage()
    message["From"], message["To"], message["Subject"] = sender, to, subject
    message["Date"] = formatdate(localtime=False)
    message["Message-ID"] = make_msgid(domain=sender.rpartition("@")[2].strip("> ") or None)
    message.set_content(body)

    try:
        if config.SMTP_SECURITY == "ssl":
            server = smtplib.SMTP_SSL(
                config.SMTP_HOST, config.SMTP_PORT, timeout=15,
                context=_trusted(),
            )
        else:
            server = smtplib.SMTP(config.SMTP_HOST, config.SMTP_PORT, timeout=15)
        with server:
            if config.SMTP_SECURITY == "starttls":
                server.starttls(context=_trusted())
            if config.SMTP_USERNAME:
                server.login(config.SMTP_USERNAME, config.SMTP_PASSWORD)
            server.send_message(message)
    except (OSError, smtplib.SMTPException) as exc:
        # The type only: a server's reply can repeat the address or the login name.
        log.error("The mail server refused a message (%s).", type(exc).__name__)
        raise MailError("The email could not be sent. Try again in a few minutes.") from exc
