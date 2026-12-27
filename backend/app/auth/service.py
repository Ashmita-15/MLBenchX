"""What signing up, signing in and resetting a password do.

An account row exists only for an address somebody has proved they can read. Until then a
sign-up is an :class:`~app.db.AuthCode`: the code went to the address, a ticket went to
the browser, and both are needed. So nobody can hold an address they do not own, and
nobody can have their own password confirmed by the person who does own it.

Sign-up and reset never say whether an address has an account. When it changes what
happens, the email says so and the screen does not.
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import re
import secrets
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

import jwt
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app import config
from app.auth import mail, passwords
from app.db import AuthAttempt, AuthCode, AuthSession, User

__all__ = ["AuthError", "Ticket", "normalise_email", "sign_up", "resend", "verify", "sign_in",
           "request_reset", "send_reset", "reset_password", "confirm_password", "change_password", "open_session", "read_token",
           "issue_token", "sign_out"]

log = logging.getLogger("mlbenchx.auth")

ISSUER = "mlbenchx"
ALGORITHM = "HS256"


class AuthError(Exception):
    """Refused, with a sentence for the person and a status for the client."""

    def __init__(self, message: str, status: int = 400, retry_after: int | None = None):
        super().__init__(message)
        self.status = status
        self.retry_after = retry_after


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _aware(moment: datetime) -> datetime:
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def _keyed(purpose: str, value: str) -> str:
    """A hash nobody can reproduce without the server's secret.

    The purpose is part of the input, so a hash made for one use is worthless for another.
    """
    return hmac.new(
        config.AUTH_SECRET.encode(), f"{purpose}\0{value}".encode(), hashlib.sha256
    ).hexdigest()


# --------------------------------------------------------------------------------------
# Limits
# --------------------------------------------------------------------------------------


def _limit(session: Session, kind: str, who: str, most: int, minutes: int) -> None:
    """Refuse once ``who`` has been counted ``most`` times in the last ``minutes``."""
    key = _keyed(f"limit:{kind}", who)
    since = _now() - timedelta(minutes=minutes)
    count, oldest = session.execute(
        select(func.count(), func.min(AuthAttempt.created_at)).where(
            AuthAttempt.key == key, AuthAttempt.created_at > since
        )
    ).one()
    if count >= most:
        left = (_aware(oldest) + timedelta(minutes=minutes) - _now()).total_seconds()
        wait = max(int(left), 1)
        spoken = f"{wait} seconds" if wait < 90 else f"{round(wait / 60)} minutes"
        raise AuthError(f"Too many tries. Wait {spoken}, then try again.", 429, wait)


def _count(session: Session, kind: str, who: str) -> None:
    """Committed at once, so a refused request still counts."""
    session.add(AuthAttempt(id=uuid.uuid4().hex, key=_keyed(f"limit:{kind}", who)))
    session.commit()


def _tidy(session: Session) -> None:
    """Drop what no limit and no code can still need."""
    session.execute(delete(AuthAttempt).where(AuthAttempt.created_at < _now() - timedelta(days=1)))
    session.execute(delete(AuthCode).where(AuthCode.expires_at < _now() - timedelta(days=1)))
    session.execute(delete(AuthSession).where(AuthSession.ends_at < _now()))
    session.commit()


# --------------------------------------------------------------------------------------
# Addresses
# --------------------------------------------------------------------------------------

#: Shape only. Whether the address is real is what the emailed code is for.
_EMAIL = re.compile(
    r"^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*"
    r"@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$"
)


def normalise_email(given: str) -> str:
    email = given.strip().lower()
    if len(email) > 254 or not _EMAIL.match(email):
        raise AuthError("That doesn't look like an email address. Check it and try again.", 422)
    return email


def _refuse_throwaway(email: str) -> None:
    domain = email.rpartition("@")[2]
    if any(domain == one or domain.endswith(f".{one}") for one in config.BLOCKED_EMAIL_DOMAINS):
        raise AuthError("Use an address you'll keep. Temporary inboxes aren't accepted.", 422)


def _require_good(password: str, email: str) -> None:
    problem = passwords.problem_with(password, email)
    if problem:
        raise AuthError(problem, 422)


# --------------------------------------------------------------------------------------
# Codes
# --------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Ticket:
    """What the browser keeps while the person reads their email."""

    ticket: str
    email: str


def _new_code(row: AuthCode) -> str:
    code = f"{secrets.randbelow(1_000_000):06d}"
    row.code_hash = _keyed(f"code:{row.id}", code)
    row.expires_at = _now() + timedelta(minutes=config.CODE_MINUTES)
    row.attempts = 0
    return code


def _open_code(
    session: Session, purpose: str, email: str, password_hash: str | None
) -> tuple[AuthCode, str, str]:
    ticket = secrets.token_urlsafe(32)
    row = AuthCode(
        id=uuid.uuid4().hex, purpose=purpose, email=email,
        ticket_hash=_keyed("ticket", ticket), password_hash=password_hash,
    )
    code = _new_code(row)
    session.add(row)
    session.commit()
    return row, ticket, code


def _account(session: Session, email: str) -> User | None:
    return session.scalars(select(User).where(User.email == email)).first()


def _send_code(session: Session, purpose: str, email: str, code: str) -> None:
    """The email for this step. Which one it is depends on whether there is an account."""
    has_account = _account(session, email) is not None
    minutes = config.CODE_MINUTES
    if purpose == "verify" and has_account:
        mail.send(email, "You already have an ML-BenchX account", (
            "Somebody, probably you, tried to create an ML-BenchX account with this address. "
            f"It already has one.\n\nSign in: {config.PUBLIC_URL}/#/sign-in\n"
            f"Forgotten your password? {config.PUBLIC_URL}/#/forgot-password\n\n"
            "If this wasn't you, there is nothing to do. Nothing has changed."
        ))
    elif purpose == "verify":
        mail.send(email, f"{code} is your ML-BenchX code", (
            f"Your code is {code}\n\nEnter it on the page where you signed up. It works for "
            f"{minutes} minutes.\n\nIf you didn't sign up for ML-BenchX, ignore this email and "
            "no account will be created."
        ))
    elif has_account:
        mail.send(email, f"{code} is your ML-BenchX reset code", (
            f"Your code is {code}\n\nEnter it on the page where you asked to reset your "
            f"password. It works for {minutes} minutes.\n\nIf you didn't ask for this, ignore "
            "this email. Your password has not changed."
        ))


def _find(session: Session, purpose: str, ticket: str) -> AuthCode:
    row = session.scalars(
        select(AuthCode).where(
            AuthCode.ticket_hash == _keyed("ticket", ticket), AuthCode.purpose == purpose
        )
    ).first()
    if row is None or row.used_at is not None:
        raise AuthError("That request is no longer open. Start again.", 410)
    return row


def _redeem(session: Session, purpose: str, ticket: str, code: str) -> AuthCode:
    """Check a code and use it up. Counts the try before looking at the answer."""
    row = _find(session, purpose, ticket)
    if _aware(row.expires_at) < _now():
        raise AuthError("That code has expired. Send a new one.", 410)
    counted = session.execute(
        update(AuthCode)
        .where(AuthCode.id == row.id, AuthCode.attempts < config.CODE_MAX_TRIES)
        .values(attempts=AuthCode.attempts + 1)
    )
    session.commit()
    if counted.rowcount != 1:
        raise AuthError("That code has been tried too many times. Send a new one.", 429)

    given = _keyed(f"code:{row.id}", re.sub(r"\D", "", code))
    if not hmac.compare_digest(given, row.code_hash):
        raise AuthError("That code isn't right. Check the email and try again.")
    used = session.execute(
        update(AuthCode)
        .where(AuthCode.id == row.id, AuthCode.used_at.is_(None))
        .values(used_at=_now())
    )
    if used.rowcount != 1:
        session.rollback()
        raise AuthError("That code has already been used.", 410)
    return row


def _limit_mail(session: Session, email: str, address: str) -> None:
    _limit(session, "mail", email, 5, 60)
    _limit(session, "mail-ip", address, 60, 60)
    _count(session, "mail", email)
    _count(session, "mail-ip", address)


# --------------------------------------------------------------------------------------
# Signing up
# --------------------------------------------------------------------------------------


def sign_up(session: Session, email: str, password: str, address: str) -> Ticket:
    email = normalise_email(email)
    _refuse_throwaway(email)
    _require_good(password, email)
    _limit_mail(session, email, address)
    _tidy(session)
    # Hashed whether or not it will be kept, so the two cases take the same time.
    hashed = passwords.hash_password(password)
    taken = _account(session, email) is not None
    _, ticket, code = _open_code(session, "verify", email, None if taken else hashed)
    _send_code(session, "verify", email, code)
    return Ticket(ticket, email)


def resend(session: Session, purpose: str, ticket: str, address: str) -> tuple[Ticket, str]:
    row = _find(session, purpose, ticket)
    _limit_mail(session, row.email, address)
    code = _new_code(row)
    session.commit()
    if purpose == "verify":
        _send_code(session, purpose, row.email, code)
    return Ticket(ticket, row.email), code


def verify(session: Session, ticket: str, code: str) -> User:
    """Create the account the code was for."""
    row = _redeem(session, "verify", ticket, code)
    if row.password_hash is None:
        session.rollback()
        raise AuthError("That code isn't right. Check the email and try again.")
    user = User(
        id=uuid.uuid4().hex, email=row.email, password_hash=row.password_hash,
        verified_at=_now(),
    )
    session.add(user)
    row.password_hash = None
    try:
        session.commit()
    except IntegrityError as exc:
        session.rollback()
        raise AuthError("That address already has an account. Sign in instead.", 409) from exc
    return user


# --------------------------------------------------------------------------------------
# Signing in
# --------------------------------------------------------------------------------------


def sign_in(session: Session, email: str, password: str, address: str) -> User:
    email = normalise_email(email)
    # Tight for one address from one place, looser overall, so that somebody guessing at
    # your password cannot easily lock you out as well.
    pair = f"{email}|{address}"
    _limit(session, "sign-in", pair, 10, 15)
    _limit(session, "sign-in-email", email, 50, 15)
    _limit(session, "sign-in-ip", address, 100, 15)
    user = _account(session, email)
    if not passwords.check(password[: passwords.MAX_LENGTH + 1], user.password_hash if user else None):
        _count(session, "sign-in", pair)
        _count(session, "sign-in-email", email)
        _count(session, "sign-in-ip", address)
        raise AuthError(
            "That email and password don't match a verified account. If you signed up but "
            "never entered the code, sign up again.", 401,
        )
    assert user is not None
    return user


def open_session(session: Session, user: User) -> str:
    """Record a sign-in and return its token."""
    row = AuthSession(
        id=uuid.uuid4().hex, user_id=user.id,
        ends_at=_now() + timedelta(days=config.SESSION_MAX_DAYS),
    )
    session.add(row)
    session.commit()
    return issue_token(user.id, row.id, _aware(row.ends_at))


def issue_token(user_id: str, session_id: str, ends_at: datetime) -> str:
    now = _now()
    expires = min(now + timedelta(days=config.SESSION_DAYS), ends_at)
    return jwt.encode(
        {"iss": ISSUER, "sub": user_id, "sid": session_id, "iat": now, "exp": expires},
        config.AUTH_SECRET, algorithm=ALGORITHM,
    )


def read_token(session: Session, token: str) -> tuple[User, AuthSession, datetime] | None:
    """Who a token belongs to and when it was issued, or ``None``.

    A valid signature is not enough. The session row must still be there, which is what
    makes signing out, a password change and a deletion immediate.
    """
    try:
        claims = jwt.decode(
            token, config.AUTH_SECRET, algorithms=[ALGORITHM], issuer=ISSUER,
            options={"require": ["exp", "iat", "sub", "sid", "iss"]},
        )
    except jwt.PyJWTError:
        return None
    found = session.execute(
        select(User, AuthSession)
        .join(AuthSession, AuthSession.user_id == User.id)
        .where(AuthSession.id == claims["sid"], User.id == claims["sub"])
    ).first()
    if found is None or _aware(found[1].ends_at) < _now():
        return None
    return found[0], found[1], datetime.fromtimestamp(claims["iat"], timezone.utc)


def sign_out(session: Session, session_id: str) -> None:
    session.execute(delete(AuthSession).where(AuthSession.id == session_id))
    session.commit()


def _end_sessions(session: Session, user_id: str) -> None:
    session.execute(delete(AuthSession).where(AuthSession.user_id == user_id))


# --------------------------------------------------------------------------------------
# Passwords
# --------------------------------------------------------------------------------------


def request_reset(session: Session, email: str, address: str) -> tuple[Ticket, str]:
    """Open a reset. The caller sends the email after answering, so that an address with
    an account does not take longer than one without."""
    email = normalise_email(email)
    _limit_mail(session, email, address)
    _, ticket, code = _open_code(session, "reset", email, None)
    return Ticket(ticket, email), code


def send_reset(email: str, code: str) -> None:
    """Runs after the response. A failure can only be logged."""
    from app.db import SessionLocal

    with SessionLocal() as session:
        try:
            _send_code(session, "reset", email, code)
        except mail.MailError:
            log.error("A reset email could not be sent.")


def reset_password(session: Session, ticket: str, code: str, password: str) -> User:
    _require_good(password, _find(session, "reset", ticket).email)
    row = _redeem(session, "reset", ticket, code)
    user = _account(session, row.email)
    if user is None:
        session.rollback()
        raise AuthError("That code isn't right. Check the email and try again.")
    user.password_hash = passwords.hash_password(password)
    _end_sessions(session, user.id)
    session.commit()
    return user


def confirm_password(session: Session, user_id: str, password: str) -> User:
    """Ask again before something serious. Limited like signing in."""
    _limit(session, "confirm", user_id, 10, 15)
    user = session.get(User, user_id)
    if user is None or not passwords.check(password[: passwords.MAX_LENGTH + 1], user.password_hash):
        _count(session, "confirm", user_id)
        raise AuthError("That isn't your current password.", 403)
    return user


def change_password(session: Session, user_id: str, current: str, new: str) -> User:
    user = confirm_password(session, user_id, current)
    _require_good(new, user.email)
    user.password_hash = passwords.hash_password(new)
    _end_sessions(session, user.id)
    session.commit()
    return user
