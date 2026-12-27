"""The account routes."""

from __future__ import annotations

from collections.abc import Iterator
from typing import Any

from fastapi import APIRouter, BackgroundTasks, Depends, Request
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from app import config
from app.auth import mail, service
from app.auth.middleware import clear_cookie, set_cookie
from app.db import SessionLocal, User

router = APIRouter(prefix="/api/auth", tags=["accounts"])


def accounts() -> Iterator[Session]:
    """A session for the account tables, which belong to no project."""
    with SessionLocal() as session:
        yield session


def _where(request: Request) -> str:
    """The caller's network address. Behind a proxy, run uvicorn with ``--proxy-headers``
    so this is the visitor's and not the proxy's."""
    return request.client.host if request.client else "unknown"


class SignUp(BaseModel):
    email: str = Field(max_length=320)
    password: str = Field(max_length=1000)


class Code(BaseModel):
    ticket: str = Field(max_length=200)
    code: str = Field(max_length=20)


class Resend(BaseModel):
    ticket: str = Field(max_length=200)
    purpose: str = Field(pattern="^(verify|reset)$")


class Forgot(BaseModel):
    email: str = Field(max_length=320)


class Reset(Code):
    password: str = Field(max_length=1000)


class ChangePassword(BaseModel):
    current: str = Field(max_length=1000)
    password: str = Field(max_length=1000)


class Confirm(BaseModel):
    password: str = Field(max_length=1000)


def _waiting(ticket: service.Ticket) -> dict[str, Any]:
    return {
        "ticket": ticket.ticket,
        "email": ticket.email,
        "minutes": config.CODE_MINUTES,
        "delivery": mail.delivery(),
    }


def _signed_in(session: Session, user: User) -> Response:
    response = JSONResponse({"user": {"id": user.id, "email": user.email}})
    set_cookie(response.headers, service.open_session(session, user))
    return response


@router.get("/me", summary="Who is signed in")
def me(request: Request) -> Any:
    user_id = getattr(request.state, "user_id", None)
    return {
        "user": {"id": user_id, "email": request.state.email} if user_id else None,
        "delivery": mail.delivery(),
    }


@router.post("/sign-up", status_code=202, summary="Ask for an account")
def sign_up(body: SignUp, request: Request, session: Session = Depends(accounts)) -> Any:
    """Emails a code. The account exists once the code is entered, and not before."""
    return _waiting(service.sign_up(session, body.email, body.password, _where(request)))


@router.post("/resend", status_code=202, summary="Send another code")
def resend(
    body: Resend, request: Request, tasks: BackgroundTasks, session: Session = Depends(accounts)
) -> Any:
    ticket, code = service.resend(session, body.purpose, body.ticket, _where(request))
    if body.purpose == "reset":
        tasks.add_task(service.send_reset, ticket.email, code)
    return _waiting(ticket)


@router.post("/verify", summary="Enter the code and create the account")
def verify(body: Code, session: Session = Depends(accounts)) -> Any:
    return _signed_in(session, service.verify(session, body.ticket, body.code))


@router.post("/sign-in", summary="Sign in")
def sign_in(body: SignUp, request: Request, session: Session = Depends(accounts)) -> Any:
    return _signed_in(session, service.sign_in(session, body.email, body.password, _where(request)))


@router.post("/sign-out", status_code=204, summary="Sign out")
def sign_out(request: Request, session: Session = Depends(accounts)) -> Response:
    service.sign_out(session, request.state.session_id)
    response = Response(status_code=204)
    clear_cookie(response.headers)
    return response


@router.post("/forgot-password", status_code=202, summary="Ask for a reset code")
def forgot(
    body: Forgot, request: Request, tasks: BackgroundTasks, session: Session = Depends(accounts)
) -> Any:
    ticket, code = service.request_reset(session, body.email, _where(request))
    tasks.add_task(service.send_reset, ticket.email, code)
    return _waiting(ticket)


@router.post("/reset-password", summary="Enter the code and choose a new password")
def reset(body: Reset, session: Session = Depends(accounts)) -> Any:
    return _signed_in(
        session, service.reset_password(session, body.ticket, body.code, body.password)
    )


@router.post("/password", summary="Change the password")
def change_password(
    body: ChangePassword, request: Request, session: Session = Depends(accounts)
) -> Any:
    """Signs every other browser out and keeps this one."""
    return _signed_in(
        session, service.change_password(session, request.state.user_id, body.current, body.password)
    )


@router.post("/delete-account", summary="Delete the account and everything in it")
def delete_account(body: Confirm, request: Request, session: Session = Depends(accounts)) -> Any:
    from app.auth.removal import remove_account

    user = service.confirm_password(session, request.state.user_id, body.password)
    response = JSONResponse({"deleted": True, **remove_account(user.id)})
    clear_cookie(response.headers)
    return response
