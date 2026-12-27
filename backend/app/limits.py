"""What one account may use, and how much heavy work this process takes on at once.

Three different protections, for a server that several people share:

* **Space.** An account may keep so many datasets and so many bytes.
* **Workers.** An account trains or tunes one thing at a time, and queues a few
  preparations, so that nobody else has to wait behind one person's hundred jobs.
* **Memory.** Requests that read a whole table take turns, because a few large tables
  open at the same moment are what a small server runs out of memory on.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from weakref import WeakValueDictionary

from fastapi import Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import config
from app.db import (
    Compilation, Dataset, PreprocessingRun, Run, TrainedModel, TrainingJob, take_turns,
)
from app.storage import get_storage

__all__ = [
    "LimitBody", "LimitReached", "check_queue", "check_space", "heavy", "unfinished_job", "usage",
]

_ACTIVE = ("queued", "running")


class LimitReached(Exception):
    """An account has as much as it may have. The message is shown as it is."""

    def __init__(self, message: str, status: int = 429) -> None:
        super().__init__(message)
        self.status = status


# --- Space ----------------------------------------------------------------------------


def _bytes_used(session: Session) -> int:
    """Everything this account has in storage. ``session`` must be limited to it."""
    keys = set(session.scalars(select(Dataset.storage_key)))
    for artifacts in session.scalars(select(Run.artifacts)):
        keys.update((artifacts or {}).values())
    keys.update(session.scalars(select(Compilation.output_key)))
    for run_id, pipeline in session.execute(select(PreprocessingRun.id, PreprocessingRun.pipeline_key)):
        keys.update((pipeline, f"runs/{run_id}/prepared_train.csv"))
    storage = get_storage()
    models = session.scalar(select(func.coalesce(func.sum(TrainedModel.size_bytes), 0)))
    return int(models or 0) + sum(storage.size(key) for key in keys if key)


def usage(session: Session) -> dict[str, int]:
    return {
        "bytes_used": _bytes_used(session),
        "bytes_allowed": config.ACCOUNT_STORAGE_BYTES,
        "datasets": int(session.scalar(select(func.count()).select_from(Dataset)) or 0),
        "datasets_allowed": config.ACCOUNT_DATASETS,
        "upload_bytes_allowed": config.MAX_UPLOAD_BYTES,
    }


def _size(count: int) -> str:
    megabytes = count / 1024 ** 2
    return f"{megabytes / 1024:.1f} GB" if megabytes >= 1024 else f"{megabytes:,.0f} MB"


def check_space(session: Session, adding: int = 0, *, dataset: bool = False) -> None:
    """Refuse work that would store more than the account may keep."""
    now = usage(session)
    if dataset and now["datasets"] >= now["datasets_allowed"]:
        raise LimitReached(
            f"You have {now['datasets']:,} datasets, which is the most an account can keep. "
            "Delete one you no longer need, then try again.", 413,
        )
    if now["bytes_used"] + adding > now["bytes_allowed"]:
        raise LimitReached(
            f"Your account is using {_size(now['bytes_used'])} of its {_size(now['bytes_allowed'])}, "
            "so there is no room for this. Delete a dataset you no longer need, then try again.", 413,
        )


# --- Workers --------------------------------------------------------------------------


def _forget_lost(session: Session, rows: list) -> list:
    from app.services import recovery

    return [row for row in rows if not recovery.close_if_lost(session, row)]


def unfinished_job(session: Session, project_id: str) -> TrainingJob | None:
    """The training or tuning this account already has under way, if any.

    Holds the account's turn until the caller commits, so two clicks at the same moment
    cannot both find nothing.
    """
    take_turns(session, f"jobs:{project_id}")
    rows = _forget_lost(session, list(session.scalars(
        select(TrainingJob).where(TrainingJob.status.in_(_ACTIVE)).order_by(TrainingJob.created_at)
    )))
    # Closing a lost job commits, which gives the turn away.
    take_turns(session, f"jobs:{project_id}")
    return rows[0] if rows else None


def check_queue(session: Session, project_id: str) -> None:
    """Refuse a preparation when this account already has several waiting."""
    take_turns(session, f"runs:{project_id}")
    waiting = _forget_lost(session, list(session.scalars(select(Run).where(Run.status.in_(_ACTIVE)))))
    take_turns(session, f"runs:{project_id}")
    if len(waiting) >= config.ACCOUNT_RUNS:
        raise LimitReached(
            f"You already have {len(waiting)} preparations waiting. Let one finish, then try again."
        )


# --- Memory ---------------------------------------------------------------------------

_everyone = asyncio.Semaphore(max(config.HEAVY_REQUESTS, 1))
_accounts: WeakValueDictionary[str, asyncio.Semaphore] = WeakValueDictionary()


@asynccontextmanager
async def _place(semaphore: asyncio.Semaphore) -> AsyncIterator[None]:
    try:
        async with asyncio.timeout(config.HEAVY_WAIT_SECONDS):
            await semaphore.acquire()
    except TimeoutError:
        raise HTTPException(
            status_code=503, detail="The server is busy with other large files. Try again in a minute."
        ) from None
    try:
        yield
    finally:
        semaphore.release()


async def heavy(request: Request) -> AsyncIterator[None]:
    """A dependency for routes that read a whole table.

    Waiting happens here, on the event loop, where it costs nothing: no thread, no
    database connection and no memory. One account never holds every place, so a person
    with slow work cannot stop everybody else's. Use it with ``scope="function"``, so the
    place is given back when the work ends and not when a slow connection has read the
    answer.
    """
    account = getattr(request.state, "user_id", "")
    own = _accounts.setdefault(account, asyncio.Semaphore(max(config.HEAVY_REQUESTS - 1, 1)))
    async with _place(own), _place(_everyone):
        yield


class LimitBody:
    """Stops reading a request once it is larger than any upload may be.

    A declared length is checked before the first byte. A body sent in chunks declares
    none, and would otherwise be written to the temporary folder until the disk is full.
    """

    def __init__(self, app: ASGIApp, limit: int, message: str) -> None:
        self.app, self.limit, self.message = app, limit, message

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        declared = dict(scope["headers"]).get(b"content-length", b"")
        if declared.isdigit() and int(declared) > self.limit:
            refusal = {"error": self.message, "code": "payload_too_large", "message": self.message, "detail": None}
            await JSONResponse(refusal, status_code=413)(scope, receive, send)
            return
        read = 0

        async def counted() -> Message:
            nonlocal read
            message = await receive()
            read += len(message.get("body", b""))
            if read > self.limit:
                raise HTTPException(status_code=413, detail=self.message)
            return message

        await self.app(scope, counted, send)
