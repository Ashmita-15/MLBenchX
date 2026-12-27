"""The gate in front of every ``/api`` route.

Closed by default: a route is private unless its exact path is in :data:`PUBLIC`, so one
added next year is private without anybody remembering to say so.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from urllib.parse import urlsplit

from anyio import to_thread
from starlette.datastructures import Headers, MutableHeaders
from starlette.requests import HTTPConnection
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import config
from app.auth import service
from app.db import SessionLocal

__all__ = ["COOKIE", "PUBLIC", "RequireSession", "clear_cookie", "set_cookie"]

COOKIE = "mlbenchx_session"

PUBLIC: frozenset[str] = frozenset({
    "/api/health",
    "/api/docs",
    "/api/docs/oauth2-redirect",
    "/api/auth/me",
    "/api/auth/sign-up",
    "/api/auth/verify",
    "/api/auth/resend",
    "/api/auth/sign-in",
    "/api/auth/forgot-password",
    "/api/auth/reset-password",
})

#: The development servers, which run on another port than the API.
DEV_ORIGINS: tuple[str, ...] = (
    "http://localhost:5173", "http://127.0.0.1:5173",
    "http://localhost:4173", "http://127.0.0.1:4173",
)

_SAFE = frozenset({"GET", "HEAD", "OPTIONS"})
_RENEW_AFTER = timedelta(days=1)


def _attributes() -> str:
    secure = "; Secure" if config.PUBLIC_URL.startswith("https://") else ""
    return f"Path=/; HttpOnly; SameSite=Lax{secure}"


def set_cookie(headers: MutableHeaders, token: str) -> None:
    headers.append("set-cookie", f"{COOKIE}={token}; Max-Age={config.SESSION_DAYS * 86400}; {_attributes()}")


def clear_cookie(headers: MutableHeaders) -> None:
    headers.append("set-cookie", f"{COOKIE}=; Max-Age=0; {_attributes()}")


def _refuse(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(
        {"error": message, "code": code, "message": message, "detail": None}, status_code=status
    )


def _same_site(headers: Headers) -> bool:
    """Whether a state-changing request came from this application's own pages.

    The cookie is SameSite=Lax, which already stops other sites' forms. This is the second
    lock. A request with neither header is not from a browser, and so carries no cookie
    that somebody else's page could be borrowing.
    """
    origin = headers.get("origin")
    if origin is None:
        return headers.get("sec-fetch-site", "none") in {"none", "same-origin", "same-site"}
    if origin == config.PUBLIC_URL or origin in DEV_ORIGINS:
        return True
    return bool(origin != "null" and urlsplit(origin).netloc == headers.get("host"))


def _identify(token: str) -> tuple[str, str, str, str | None] | None:
    """User id, session id, email, and a replacement token when this one is a day old."""
    with SessionLocal() as session:
        found = service.read_token(session, token)
        if found is None:
            return None
        user, row, issued = found
        renewed = None
        if datetime.now(timezone.utc) - issued > _RENEW_AFTER:
            renewed = service.issue_token(user.id, row.id, service._aware(row.ends_at))
        return user.id, row.id, user.email, renewed


class RequireSession:
    """Plain ASGI rather than ``BaseHTTPMiddleware``, which buffers event streams badly."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        path = scope.get("path", "")
        if scope["type"] != "http" or not (path == "/api" or path.startswith("/api/")):
            await self.app(scope, receive, send)
            return

        connection = HTTPConnection(scope)
        if scope["method"] not in _SAFE and not _same_site(connection.headers):
            refusal = _refuse(403, "cross_site", "That request came from another site, so it was refused.")
            await refusal(scope, receive, send)
            return

        token = connection.cookies.get(COOKIE)
        who = await to_thread.run_sync(_identify, token) if token else None
        if who is None:
            if path in PUBLIC or scope["method"] == "OPTIONS":
                await self.app(scope, receive, send)
                return
            await _refuse(401, "sign_in_required", "Sign in to continue.")(scope, receive, send)
            return

        user_id, session_id, email, renewed = who
        connection.state.user_id = user_id
        connection.state.session_id = session_id
        connection.state.email = email

        async def finish(message: Message) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                # One account's answers must never be kept by a cache in between.
                headers.setdefault("cache-control", "private, no-store")
                if renewed and "set-cookie" not in headers:
                    set_cookie(headers, renewed)
            await send(message)

        await self.app(scope, receive, finish)
