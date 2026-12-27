"""Deleting an account, and everything that was ever stored for it."""

from __future__ import annotations

from sqlalchemy import delete, select

from app.db import (
    Dataset, ProgressEvent, Run, SessionLocal, TimestampedProjectMixin, User, _owned_classes,
    scope_to,
)
from app.progress import owned_prefix
from app.storage import get_storage

__all__ = ["remove_account"]


def remove_account(user_id: str) -> dict[str, int]:
    """Rows first and files second, for the reason ``delete_dataset`` gives."""
    from app.planning_api import _storage_keys_of

    with scope_to(SessionLocal(), user_id) as session:
        datasets = session.scalars(select(Dataset)).all()
        keys = {key for one in datasets for key in _storage_keys_of(one, session)}
        runs = list(session.scalars(select(Run.id)))
        for one in datasets:
            session.delete(one)
        session.flush()
        # Whatever does not hang off a dataset, such as stored results.
        for cls in _owned_classes():
            assert issubclass(cls, TimestampedProjectMixin)
            session.execute(delete(cls).execution_options(synchronize_session=False))
        session.commit()

    with SessionLocal() as session:
        # The narration is written by workers under a run id or a private token.
        session.execute(delete(ProgressEvent).where(
            ProgressEvent.stream_id.in_(runs)
            | ProgressEvent.stream_id.startswith(owned_prefix(user_id), autoescape=True)
        ))
        session.execute(delete(User).where(User.id == user_id))
        session.commit()

    storage = get_storage()
    for key in keys:
        storage.delete(key)
    return {"datasets": len(datasets), "files": len(keys)}
