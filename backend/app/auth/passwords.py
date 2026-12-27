"""Password rules and hashing. Length and a list of common choices, no composition rules:
"one capital and one symbol" produces ``Password1!`` and nothing safer."""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets

__all__ = ["check", "hash_password", "problem_with"]

MIN_LENGTH = 10
MAX_LENGTH = 128

# scrypt at 2**15 costs about 32 MB and a tenth of a second for every guess.
_LOG_N, _R, _P = 15, 8, 1

_COMMON = frozenset(
    """1234567890 12345678910 123456789a 0123456789 1111111111 0987654321 1q2w3e4r5t
    1qaz2wsx3edc qwertyuiop qwerty1234 qwerty12345 qwerty123456 password12 password123
    password1234 password12345 passw0rd123 p@ssword123 iloveyou12 iloveyou123 welcome123
    welcome1234 admin12345 admin123456 administrator letmein123 abcdefghij abcd123456
    abc1234567 abc123456789 football123 baseball123 basketball princess123 sunshine123
    superman123 charlie123 dragon12345 monkey12345 michael123 computer123 changeme123
    changeme1234 secret12345 mypassword mypassword1 mlbenchx123 machinelearning
    zaq12wsxcde asdfghjkl1 asdfghjkl123 aaaaaaaaaa""".split()
)


def problem_with(password: str, email: str = "") -> str | None:
    """Why this password is refused, or ``None``."""
    if len(password) < MIN_LENGTH:
        return f"Use at least {MIN_LENGTH} characters. A few unrelated words work well."
    if len(password) > MAX_LENGTH:
        return f"Use at most {MAX_LENGTH} characters."
    lowered = password.strip().lower()
    if lowered in _COMMON or len(set(lowered)) < 4:
        return "That password is one of the first anybody would guess. Choose another."
    if email and lowered in {email, email.split("@")[0]}:
        return "Your password can't be your email address."
    return None


def _derive(password: str, salt: bytes, log_n: int, r: int, p: int) -> bytes:
    return hashlib.scrypt(
        password.encode("utf-8"), salt=salt, n=2**log_n, r=r, p=p,
        maxmem=256 * 2**log_n * r, dklen=32,
    )


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    derived = _derive(password, salt, _LOG_N, _R, _P)
    return "$".join(
        ["scrypt", str(_LOG_N), str(_R), str(_P),
         base64.b64encode(salt).decode(), base64.b64encode(derived).decode()]
    )


#: Checked when there is no account, so that a wrong address takes as long as a wrong
#: password and the difference cannot be timed.
_NOBODY = hash_password(secrets.token_urlsafe(24))


def check(password: str, stored: str | None) -> bool:
    try:
        _, log_n, r, p, salt, expected = (stored or _NOBODY).split("$")
        derived = _derive(password, base64.b64decode(salt), int(log_n), int(r), int(p))
        matches = hmac.compare_digest(derived, base64.b64decode(expected))
    except ValueError:
        return False
    return matches and stored is not None
