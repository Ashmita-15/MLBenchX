"""Closing work whose worker disappeared.

A worker process can be stopped from outside: by the system when memory runs out, by a
time limit, or by a restart. It cannot record that itself, so the row would say "running"
for ever and its owner would wait for something that is never coming.

There are two ways here. Celery reports a process it lost, which closes the work within
seconds (:func:`close`). When there was nobody left to report it, the work is closed the
next time somebody looks at it (:func:`close_if_lost`).
"""

from __future__ import annotations

import logging
import time
from datetime import datetime, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import config
from app.db import ProgressEvent, Run, SessionLocal, TrainingEvent, TrainingJob
from app.services import jobs, planning, training

__all__ = ["ACTIVE", "close", "close_if_lost"]

log = logging.getLogger("mlbenchx.recovery")

ACTIVE = ("queued", "running")

LOST = "The server stopped this before it finished, most likely because it ran out of memory. Start it again."


def _give_up(session: Session, row: Run | TrainingJob) -> None:
    if isinstance(row, Run):
        planning.abandon_run(session, row, LOST)
        return
    jobs.mark_failed(session, row, jobs.JobError(LOST))
    jobs.record(session, row.id, jobs.event(
        phase="job", subject=row.id, state="failed", fact=LOST, evidence={"job_id": row.id},
    ))
    session.commit()
    jobs.discard_scratch(row.id, training.FAMILIES)


def close(kind: str, row_id: str) -> str:
    """Finish what can be finished, and otherwise say that it stopped. Runs in a worker.

    When one of six models took its process down with it, the other five have scores. They
    are ranked as usual and the sixth is listed with the reason.
    """
    from app.services.training_job import finish_job

    with SessionLocal() as session:
        row = session.get(Run if kind == "run" else TrainingJob, row_id)
        if row is None or row.status not in ACTIVE:
            return "nothing to do"
        if isinstance(row, TrainingJob) and row.kind == "train":
            parts = jobs.stored_parts(row_id, training.FAMILIES)
            # Ranking that has started and still ended here is what failed. Trying it
            # again would fail again.
            ranked = any(one["phase"] == "assemble" for one in jobs.events_since(session, row_id))
            if not ranked and any(part["payload"]["status"] == "succeeded" for part in parts):
                run_id = row.run_id
                session.close()
                try:
                    finish_job(row_id, run_id, parts)
                except Exception:  # noqa: BLE001 - it has recorded the reason on the job
                    log.exception("Job %s could not be finished from what it had.", row_id)
                return "finished"
        _give_up(session, row)
        return "failed"


def _queue_is_empty() -> bool:
    """Whether no work is waiting for a worker. False when the queue can't be asked."""
    from app.celery_app import celery

    try:
        with celery.connection_for_read(connect_timeout=2) as connection:
            channel = connection.default_channel
            name = celery.conf.task_default_queue
            return int(channel.queue_declare(queue=name, passive=True).message_count) == 0
    except Exception:  # noqa: BLE001 - every transport has its own errors
        return False


def close_if_lost(session: Session, row: Run | TrainingJob) -> bool:
    """Close ``row`` if nobody can be working on it any more. Says whether it did.

    Work that has said nothing for longer than a task may live is not running. It could
    still be waiting its turn behind other people's, so the queue has to be empty too.
    """
    if row.status not in ACTIVE:
        return False
    if isinstance(row, Run):
        latest = select(func.max(ProgressEvent.created_at)).where(ProgressEvent.stream_id == row.id)
    else:
        latest = select(func.max(TrainingEvent.created_at)).where(TrainingEvent.job_id == row.id)
    news: datetime | None = jobs.as_utc(session.scalar(latest) or row.created_at)
    if news is None or (datetime.now(timezone.utc) - news).total_seconds() < config.CELERY_TASK_TIME_LIMIT + 120:
        return False
    if not _queue_is_empty():
        return False
    _give_up(session, row)
    return True


def missing_part(family: str) -> dict:
    """What stands in for a model whose process was stopped while fitting it."""
    now = time.time()
    return {
        "family": family, "started": now, "finished": now,
        "payload": {
            "status": "failed",
            "reason": "The server stopped this model before it finished, most likely because it ran out of memory.",
        },
    }
